# Assignment Scenario Answers

Each scenario below describes **exact implemented behavior** in this codebase, including idempotency/recovery mechanics, operator visibility, manual steps, and honest gaps.

---

## 1. Zoho Books Unavailable for Six Hours at Month-End

- **What happens:**
  - `zohoHttpClient` retries transient HTTP `429 / 502 / 503 / 504` and network timeouts up to 2 times for `GET` requests, while `POST` and `PUT` mutations enforce `retryTransient: false` to prevent duplicate remote creation.
  - Before any customer, sales order, invoice, or payment `POST`, the service persists write-ahead `outcome: 'UNKNOWN'` on an `OutboxEvent` row inside PostgreSQL.
- **How the implementation handles it:**
  - Bounded in-request search reconciliation (`3` attempts: `0ms`, `500ms`, `1500ms` delays) checks whether the object was created despite the timeout/5xx. When Books stays down for 6 hours, `OutboxEvent` stays `PENDING` with `payload.outcome = 'UNKNOWN'`, and scheduled invoice jobs stay `PENDING` in PostgreSQL (`nextRetryAt <= now()`).
  - For customer/sales order/invoice/payment sync, no duplicate `POST` is ever permitted while `payload.outcome === 'UNKNOWN'`.
- **Idempotency & recovery behavior:**
  - Once Zoho Books recovers, BullMQ's `milestone-invoice-scheduler` (60s interval) picks up due scheduled invoice `OutboxEvent`s automatically, `forward-unknown-outbox-recovery` (`outboxRecoveryService`) reconciles stale `PENDING` `OutboxEvent` rows where `payload.outcome === 'UNKNOWN'` via Zoho Books `GET` searches before allowing any retry, and `books-reconciliation-scheduler` (5 min interval) retries eligible `FAILED` `IntegrationEvent`s (`attempts < 5`) and repairs missed webhooks.
  - Persistent daily API quota protection (`zohoQuotaGuard`) respects HTTP `429` / `Retry-After` / Zoho quota-limit responses, pauses scheduled workers safely without duplicating mutations, and exposes quota cooldown alerts on the Dashboard Overview.
- **What an operator sees:** `ApiLog` displays `502 / 503 / 504` (or `429 ZOHO_QUOTA_EXHAUSTED` when quota-paused) sanitized errors; Deal Detail and Integration Logs show `UNKNOWN` / `FAILED` states and un-triggered milestones (`NOT_INVOICED`).
- **Manual intervention:** Wait for Zoho Books restoration (or clear transient outage); automatic workers (`forward-unknown-outbox-recovery` and `books-reconciliation-scheduler`) recover safely once cooldown clears, or run `npm run reconcile:books -- --execute` / `sync:demo-sales-order -- --execute` / `payment:demo -- --execute`.

---

## 2. Deal Reopened After the First Invoice

- **What happens:**
  - In Zoho CRM, a sales rep changes a Deal from `Closed Won` back to an earlier stage (`Negotiation/Review`) after the Signing invoice (`INV-000001`) has already been issued in Zoho Books.
- **How the implementation handles it:**
  - Both the authenticated CRM webhook endpoint (`POST /api/webhooks/zoho-crm`) and scheduled reconciliation's CRM drift check (`dealLifecycleService.evaluateAndHandleCrmDealChange`) compare CRM `Stage` (`!== 'Closed Won'`) and `Amount` against the local synced `Deal` and `SalesOrder`.
  - Issued invoices and recorded payment allocations are **never** silently voided or modified. Instead, the Deal is placed on `DealIntegrationStatus.ON_HOLD`, pending future `OutboxEvent` milestone schedules (`ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED`) are paused, an immutable `IntegrationEvent` (`deal.reopened`) audit record is persisted, and `milestoneInvoiceService` blocks any future milestone invoicing (`BLOCKED_PRECONDITION`) until explicit operator resolution (`POST /api/finance/deals/:crmDealId/resolve-hold` with `APPROVE_CONTINUATION` or `CANCEL_FUTURE_MILESTONES`).
- **Idempotency & recovery behavior:**
  - Reverse sync never overwrites CRM-owned `Stage`, and if an admin voids `INV-000001` in Zoho Books, webhook/reconciliation marks `Invoice.status = VOID` and `Milestone.invoiceStatus = VOID`.
  - **Remaining Operational Gap:** If Zoho CRM workflow notifications are not configured to push `POST /api/webhooks/zoho-crm`, detection waits for the next `books-reconciliation-scheduler` polling cycle. Automatic invoice voiding/credit-noting in Zoho Books remains intentionally manual to prevent unauthorized financial deletions.
- **What an operator sees:** Deal Detail displays an amber **Future Milestone Invoicing Held Pending Operator Resolution** banner with the discrepancy explanation (`Stage`, issued invoice count, payment presence) and authorized **Approve Continuation** / **Cancel Future Milestones** actions.
- **Manual intervention required:** Operator reviews CRM vs Books and clicks **Approve Continuation** or **Cancel Future Milestones** (plus manual Books credit note/void if already-issued invoices must be reversed).

---

## 3. Contract Amount Changes After Sales Order Creation (Before Second Invoice)

- **What happens:**
  - Suppose `Deals.Amount` in CRM changes from `AED 120,000` to `AED 150,000` after `SO-00001` and Signing `INV-000001` (`AED 63,000`) are created, before the Go-live invoice is issued.
- **How the implementation handles it:**
  - `dealLifecycleService.evaluateAndHandleCrmDealChange` detects the contract subtotal mismatch (`crmAmount !== Deal.dealValue`) on CRM webhook arrival or scheduled reconciliation check.
  - Issued `INV-000001` (`63,000`) and historical payments remain untouched; the Deal transitions to `ON_HOLD` and pending Go-live/Final scheduled `OutboxEvent`s are paused so future milestones are never invoiced at stale amounts silently.
- **Idempotency & recovery behavior:**
  - Historical invoices and allocations stay consistent with Zoho Books. Once an operator resolves the amendment in Zoho Books / CRM and calls `POST /api/finance/deals/:crmDealId/resolve-hold`, remaining milestones resume or cancel cleanly.
  - **Remaining Operational Gap:** Modifying a live Books Sales Order line price and proportionally re-allocating remaining un-invoiced milestones is still an explicit operator amendment workflow rather than automatic `PUT /salesorders/{id}`.
- **What an operator sees:** `Deal.integrationStatus = ON_HOLD` with exact currency mismatch details in Deal Detail and `IntegrationEvent` audit history.
- **Manual intervention required:** Issue an amendment or agree continuation in CRM/Books, then resolve the hold via the Dashboard or `POST /api/finance/deals/:crmDealId/resolve-hold`.

---

## 4. Duplicate or Out-of-Order Closed Won Events

- **What happens:**
  - CRM or an automation triggers "Closed Won" multiple times concurrently, or an earlier `invoice.sent` / `Closed Won` event arrives out of order after a later invoice/payment event.
- **How the implementation handles it:**
  - **Forward Sync (`customerSyncService`, `salesOrderSyncService`, `milestoneInvoiceService`, `paymentSyncService`):** Every operation acquires a PostgreSQL transaction-scoped advisory lock (`pg_advisory_xact_lock`) plus a leased `OutboxEvent` row keyed by deterministic keys (`books-salesorder:<orgId>:<crmDealId>`, `books-invoice:<orgId>:<crmDealId>:<MILESTONE>`).
  - Concurrent worker 2 waits on the lease (`acquireLeaseWithBoundedWait`), sees `existingSalesOrder` / `existingInvoice` persisted by worker 1, verifies remotely via `GET`, and returns `EXISTING_MAPPING` without a second `POST`.
  - **Reverse Sync (`reverseSyncService`):** `IntegrationEvent` deduplicates identical webhooks (`books-webhook:ext:<id>` / `books-webhook:sha256:<hash>`) as `DUPLICATE_EVENT`; older `remoteTimestamp` events return `STALE_EVENT`; `DELETED` local invoices never resurrect; and a `payment.*` webhook arriving before `invoice.created` automatically fetches the missing remote invoice by `zohoInvoiceId` and links it to its `SalesOrder` before allocating payment.
- **What an operator sees:** Single `SalesOrder` and `Milestone` set cleanly; duplicate/stale inbound events logged in `IntegrationEvent` with status `PROCESSED` / `IGNORED` and concise reason.
- **Manual intervention required:** None.

---

## 5. Invoice Voided and Reissued

- **What happens:**
  - `INV-000001` (`63,000.00`) is voided in Zoho Books and replaced manually or via sync with `INV-000002`.
- **How the implementation handles it:**
  - Webhook (`invoice.voided` / `invoice.updated` with `status: void`) or scheduled reconciliation calls `GET /books/v3/invoices/{id}`, transitions `INV-000001` to `InvoiceStatus.VOID`, zeroes `balanceDue`, sets `voidedAt`, and updates linked `Milestone.invoiceStatus = VOID`.
  - `computeDealFinancialMetrics` and `computeCollectionsAging` skip `InvoiceStatus.VOID` and `InvoiceStatus.DELETED` rows, so `total_invoiced` drops to `0` (`Uninvoiced_Amount = 126,000`) and voided balances are never counted in aging.
  - When replacement `INV-000002` (referencing `<crmDealId>-SIGNING` under `salesOrderId`) appears in Zoho Books, `reconcileDealGraphInternal` detects the voided predecessor freed the milestone slot (`usedMilestoneIds`), inserts `INV-000002`, re-links `SIGNING` milestone, and updates `Milestone.invoiceStatus` and CRM metrics.
- **What an operator sees:** Deal Detail lists `INV-000001` (`VOID`) and `INV-000002` (`SENT`/`PARTIALLY_PAID`/`PAID`), with accurate un-inflated totals across Overview, Deals, and Collections.
- **Manual intervention required:** If the replacement invoice should be issued by automation rather than manually in Zoho Books, ensure a new idempotency key or replacement workflow is used because the original `SIGNING` `OutboxEvent` (`books-invoice:<orgId>:<dealId>:SIGNING`) remains `COMPLETED` for `INV-000001` (design safeguard against accidental double-invoicing; documented limitation for re-issuance).

---

## 6. One Payment Allocated Across Invoices Belonging to Two Different Deals

- **What happens:**
  - A customer remits `AED 50,000` in Zoho Books as a single `CustomerPayment` (`amount = 50,000`), allocating `AED 30,000` to Deal 1's invoice and `AED 20,000` to Deal 2's invoice.
- **How the implementation handles it:**
  - PostgreSQL separates `Payment` (`zohoPaymentId` unique, `amount = 50,000`) from `PaymentAllocation` (`@@unique([paymentId, invoiceId])`, storing `allocatedAmount = 30,000` on Invoice 1 and `20,000` on Invoice 2).
  - `computeDealFinancialMetrics` sums `PaymentAllocation.allocatedAmount` per Deal invoice graph: Deal 1 sees **only** `30,000` collected and Deal 2 sees **only** `20,000` collected; combined Dashboard Overview & Collections Aging sum to `50,000` with zero double-counting.
- **Idempotency & recovery behavior:**
  - `reverseSyncService.handleBooksWebhook` fetches the live Books payment (`getCustomerPaymentById`), resolves **all** owning tracked Deals (`findDealsByBooksIdentifiers` across every invoice allocation), acquires each Deal's advisory lock in deterministic order, reconciles every affected Deal synchronously, and updates all affected CRM Deals cleanly. Scheduled reconciliation (`runScheduledReconciliation`) provides defense-in-depth across all tracked Deals.
  - **Remaining Scope Note:** Forward CLI payment creation (`paymentSyncService`) targets one invoice per invocation, whereas Zoho Books multi-deal split payments created/recorded in Books sync back automatically across all deals.
- **What an operator sees:** Both Deal Detail pages display the shared payment `#`, total `50,000`, and each Deal's specific `PaymentAllocation` slice (`30,000` vs `20,000`).
- **Manual intervention required:** None.

---

## 7. Daily API Limit Reached

- **What happens:**
  - Zoho CRM or Zoho Books rejects requests with HTTP `429` (`ZOHO_RATE_LIMITED`) or quota-exhaustion errors once daily or burst API quotas are hit.
- **How the implementation handles it:**
  - `zohoHttpClient` respects `Retry-After` headers (capped at `10,000 ms`) with up to 2 exponential-backoff retries (`250ms`, `500ms`) for idempotent `GET` requests, and integrates `zohoQuotaGuard` (`backend/src/lib/zohoQuotaGuard.ts`).
  - Persistent HTTP `429` / daily-limit responses record a cooldown / circuit pause in PostgreSQL (`system:quota-circuit:<provider>`) + memory, causing subsequent Zoho requests to fail fast with `429 ZOHO_QUOTA_EXHAUSTED` and causing BullMQ workers (`milestone-invoice-scheduler`, `forward-unknown-outbox-recovery`, `books-reconciliation-scheduler`) to pause execution cleanly until `resetAt`.
  - Inbound webhooks encountering quota exhaustion retain `IntegrationEventStatus.FAILED` for automatic retry after `resetAt`, and `reconcileDealGraphInternal` checks `isCrmMetricsDrifted` before issuing CRM `PUT` calls.
- **What an operator sees:** Dashboard Overview renders a **Zoho API Quota Circuit Breaker Active** alert banner with provider, reason, and `resetAt`; `ApiLog` records `429 ZOHO_QUOTA_EXHAUSTED` with `0` wasted upstream calls while paused.
- **Manual intervention required:** Automatic resume occurs once `now >= resetAt`; operators can also retry any exhausted `IntegrationEvent` (`attempts >= 5`) via Dashboard Retry once quota resets.
