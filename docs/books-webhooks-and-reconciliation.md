# Zoho Books Reverse Sync, Webhooks, and Scheduled Reconciliation

This document describes how the platform receives Zoho Books lifecycle events, verifies authenticity, reconciles out-of-order or missed changes against authoritative Zoho Books APIs, and synchronizes integration-owned financial metrics back to Zoho CRM Deals.

## 1. Webhook Endpoint & Security

- **Endpoint:** `POST /api/webhooks/zoho-books`
- **Reconciliation Trigger (Internal Auth):** `POST /api/webhooks/reconcile/zoho-books` (protected by `INTERNAL_API_KEY` via `Authorization: Bearer <key>` or `x-api-key: <key>`; defaults to `dryRun: true` unless `{ "dryRun": false }` or `?execute=true` is supplied).

### Zoho Books HMAC-SHA256 Signature Verification

Zoho Books Automation Webhooks authenticate requests using the `X-Zoho-Webhook-Signature` header:

1. Configure `ZOHO_BOOKS_WEBHOOK_SECRET` in `.env` with the shared secret token from **Zoho Books > Settings > Automation > Webhooks**.
2. `backend/src/app.ts` captures exact UTF-8 request body bytes (`req.rawBody`) during `express.json` / `express.urlencoded` parsing before JSON deserialization.
3. `verifyZohoBooksWebhookSignature` reconstructs Zoho's signed string:
   - Query parameters sorted alphabetically by key and concatenated as `key + value` with no separators (plus sorted form parameters when `application/x-www-form-urlencoded`).
   - Exact raw JSON body appended immediately after sorted query parameters (for JSON requests).
   - HMAC-SHA256 digest encoded as Base64 and compared in constant time (`crypto.timingSafeEqual`).
4. Requests fail closed with:
   - `503 WEBHOOK_SECRET_NOT_CONFIGURED` if `ZOHO_BOOKS_WEBHOOK_SECRET` is unset.
   - `401 INVALID_WEBHOOK_SIGNATURE` if the header is missing or does not match.

## 2. Supported Events & Payload Handling

Inbound webhooks are normalized by `parseZohoBooksWebhookPayload` (`backend/src/modules/reconciliation/reverseSyncService.ts`), supporting both native Zoho Books webhook bodies (`{ event_type, invoice }` / `{ payment }`) and Zoho workflow webhooks (`{ invoice_id, ... }`, `{ payment_id, ... }`, or `JSONString`):

- **Invoices:** `invoice.created`, `invoice.updated`, `invoice.sent`, `invoice.paid`, `invoice.voided`, `invoice.deleted`
- **Customer Payments:** `payment.created`, `payment.updated`, `payment.voided`, `payment.deleted`

### Never Trust Webhook Payloads Blindly

Even after signature verification, webhook payload amounts and statuses are **never** written directly to local tables or CRM:

1. Inbound payload is redacted (`redactSensitiveData`) and persisted in PostgreSQL `IntegrationEvent` (`source = ZOHO_BOOKS`).
2. `handleBooksWebhook` fetches authoritative state from Zoho Books API (`GET /books/v3/invoices/{id}`, `GET /books/v3/customerpayments/{id}`, and `GET /books/v3/invoices` / `GET /books/v3/customerpayments`) logged through `ApiLog` with `correlationId` and credential redaction.
3. `404` or Zoho error code `1002` (`"does not exist"`) from `getInvoiceById` or `getCustomerPaymentById` is treated authoritatively as remote deletion.

## 3. Duplicate & Out-of-Order Event Protection

1. **Deduplication (`IntegrationEvent`):**
   - Uses explicit event delivery ID (`x-zoho-webhook-id`, `x-zoho-event-id`, `event_id`, `webhook_id`) as `books-webhook:ext:<id>`, or a deterministic SHA-256 hash of the raw payload (`books-webhook:sha256:<hash>`).
   - Previously `PROCESSED` or `IGNORED` events return `200 { outcome: "DUPLICATE_EVENT" }` with zero remote API calls or database mutations.
2. **Stale / Out-of-Order Protection:**
   - Events carrying a `remoteTimestamp` (`deleted_time`, `voided_time`, `last_modified_time`, `updated_time`, `event_time`) older than a previously `PROCESSED` event for the same `(entityType, entityId)` are marked `IGNORED` (`outcome: "STALE_EVENT"`).
   - Locally `DELETED` invoices cannot be resurrected by delayed `invoice.updated` or `invoice.sent` events unless confirmed active in Zoho Books.
   - If a `payment` webhook arrives before an invoice exists locally, the referenced remote invoice is fetched and upserted (when linked to a tracked `SalesOrder`) before payment allocation proceeds.
3. **Cross-Process Concurrency Lock:**
   - Every Deal reconciliation acquires both a PostgreSQL transaction advisory lock (`pg_advisory_xact_lock`) and an `OutboxEvent` lease (`books-reverse-sync-lock:<crmDealId>`).

## 4. Reconciled State & CRM Integration-Only Write-Back

`reconcileDealGraphInternal` handles:

- **Partial & Full Payments:** Upserts `Payment` and `PaymentAllocation`, updates `Invoice.balanceDue` and `Invoice.status` (`PARTIALLY_PAID` / `PAID`), and updates `Milestone.invoiceStatus`.
- **Invoice Void & Deletion:** Transitions `Invoice.status` to `VOID` (`voidedAt`) or `DELETED` (`deletedAt`), zeroes remaining balance due, and sets linked `Milestone.invoiceStatus = VOID`. Voided and deleted invoices are excluded from `total_invoiced`.
- **Payment Deletion, Void & Reversal / Unapplication:**
  - Deleted or voided Books payments mark `Payment.status = VOID` (`voidedAt`), excluding them from collected totals and restoring invoice `balanceDue`.
  - Unapplied payments (`unused_amount = amount`, `invoices = []`) remove stale `PaymentAllocation` rows, set `Payment.status = UNAPPLIED`, and restore invoice balance due and status.
- **CRM Metric Sync:** Recomputes Deal metrics via `computeDealFinancialMetrics` (`Prisma.Decimal`) and updates **only** integration-owned CRM fields (`Integration_Status`, `Zoho_sales_order_id`, `Sales_Order_Total`, `total_invoiced`, `Total_Collected`, `Unpaid_Invoiced_Amount`, `Uninvoiced_Amount`, `Overdue_Amount`, `Invoiced_Percentage`, `Collected_Percentage`, `next_due_date`, `last_synced_at`) without modifying CRM-owned fields.

## 5. Scheduled Reconciliation & CLI

- **BullMQ Worker (`backend/src/worker.ts`):** Registers `books-reconciliation-scheduler` (`BOOKS_RECONCILIATION_INTERVAL_MS`, default `300000` ms / 5 minutes):
  1. Retries retryable `FAILED` `IntegrationEvent` records (`attempts < 5`).
  2. Scans every Deal linked to a Zoho Books `SalesOrder` against live Books invoices and customer payments.
  3. Checks Zoho CRM Deal integration fields for drift and updates CRM when local state changed or CRM fields drifted.
- **CLI Runner (`backend/src/scripts/reconcileBooks.ts`):**
  - Dry-run check (read-only, default):
    ```bash
    npm run reconcile:books
    npm run reconcile:books -- --deal 8626000000268001
    ```
  - Execute live local repair & CRM metric sync:
    ```bash
    npm run reconcile:books -- --execute
    ```
