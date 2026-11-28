# API Call Efficiency and Audit Report

## 1. Observed `ApiLog` Summary (PostgreSQL Live Telemetry)

Measured directly from the local PostgreSQL `ApiLog` table across initial connectivity verification, CRM metadata/demo discovery, Customer sync, Sales Order sync (`SO-00001`), Signing Invoice creation (`INV-000001`), Partial Payment recording (`12406000000006195`), and read-only dry-run checks:

- **Total Logged Zoho API Calls:** `196` across `40` distinct `correlationId` runs
- **Retries Used (`retryCount` sum):** `0` (zero transient retry waste)

| Provider | Method | Outcome | Count | Avg Duration (ms) | Notes |
|---|---|---|---:|---:|---|
| `CRM` | `GET` | Success | `113` | `603.1` | Metadata discovery, Deal/Account/Contact/Product reads, verification, dry-runs |
| `CRM` | `GET` | Failed | `1` | `508.0` | Diagnostic/negative test during early endpoint verification |
| `CRM` | `POST` | Success | `7` | `470.7` | Seeded demo Account, Contact, Product, Deal (`COMPLYANCE_DEMO_SEED_V1`) + associations |
| `CRM` | `PUT` | Success | `2` | `376.5` | Integration-owned CRM Deal metric write-backs (`8626000000268001`) |
| `ZOHO_BOOKS` | `GET` | Success | `63` | `480.8` | Org, tax config checks, item verification, read-back confirmations, dry-runs |
| `ZOHO_BOOKS` | `GET` | Failed | `1` | `167.0` | Expected pre-sync lookup / negative API probe |
| `ZOHO_BOOKS` | `POST` | Success | `9` | `565.2` | Books customer, `SO-00001`, SO `open`, `INV-000001`, `sent`, `PAY-1` |

---

## 2. Per-Workflow API Call Budget Breakdown

Counts below reflect exact code-path call counts observed in services and automated test traces (`paymentSync.test.ts`, `salesOrderSync.test.ts`, `milestoneInvoice.test.ts`, `reverseSync.test.ts`):

| Workflow Scenario | CRM Calls | Zoho Books Calls | Total Calls | Basis (Measured vs Estimated) |
|---|---:|---:|---:|---|
| **Initial Customer Sync (create)** | 2 `GET` (Account, Contact) | 2 `GET` (tax/name search) + 1 `POST` + 1 `GET` read-back | **6** | Observed code path (`customerSyncService`) |
| **Initial Sales Order Sync (`SO-00001`)** | 2 `GET` + 1 `PUT` (metrics write-back) | 5 `GET` (Item, SO fields, Taxes, Tax Prefs, existing search) + 1 `POST` + 1 `GET` read-back | **10** | Observed in Task 012/012.3 pre-flight (`6` GET) + execute trace |
| **Signing Invoice Issue (`INV-000001`)** | 0 | 1 `GET` (SO) + [1 `POST` open if draft] + 1 `POST` (`/invoices`) + 1 `GET` read-back | **3–4** | Observed in `milestoneInvoiceService` |
| **Partial Payment + CRM Update (`PAY-1`)** | 1 `PUT` (Deals metrics) | 1 `GET` (Invoice) + [1 `POST` mark sent if draft] + 1 `POST` (`/customerpayments`) + 1 `GET` read-back | **4–5** | Observed in `paymentSyncService` |
| **Full Happy-Path Deal Lifecycle (1 SO + 1 Inv + 1 Pay)** | 4 `GET` + 2 `PUT` | 8 `GET` + 5 `POST` + 3 `GET` read-backs | **22** | **Estimate** (sum of steps above for 1 deal, 1 invoice, 1 payment) |
| **Repeat / Unchanged Forward Sync** | 0 (or 1 `PUT` only when confirming payment metrics) | 1 `GET` read verification | **1–2** | Observed in `EXISTING_MAPPING` idempotency paths (`paymentSync.test.ts`, `salesOrderSync.test.ts`) |
| **Duplicate Inbound Webhook** | **0** | **0** | **0** | Verified in `reverseSync.test.ts` (short-circuits on `IntegrationEvent`) |
| **Stale Out-of-Order Webhook** | **0** | **0** (or 1 `GET` check for deleted non-resurrection) | **0–1** | Verified in `reverseSync.test.ts` |
| **Scheduled Reconciliation (Unchanged Deal / No Drift)** | 1 `GET` (`/Deals/{id}`) | 1 `GET` (`listInvoices`) + `N` `GET` (`getInvoiceById`) + 1 `GET` (`listCustomerPayments`) + `M` `GET` (`getCustomerPaymentById`) | **1 CRM + 4 Books** *(1 inv, 1 pay)* | **Measured** on live demo dry-run (`dealsScanned: 1`, `crmUpdatesPerformed: 0`) |
| **Retry After Uncertain POST Timeout** | 0 until resolved | 1 failed `POST` + `1..3` `GET` reconciliation searches + 1 `GET` read-back | **3–5 Books + 1 CRM** | Observed in timeout tests (`maxAttempts=3`) |

---

## 3. How Unnecessary API Calls Are Avoided

1. **Database-First Idempotency & Caching:** Local PostgreSQL records (`Customer.zohoContactId`, `ProductMapping`, `SalesOrder.zohoSalesOrderId`, `Invoice.zohoInvoiceId`, `Payment.zohoPaymentId`) short-circuit duplicate customer/SO/invoice/payment creations without repeating search fan-outs.
2. **Webhook Inbox Deduplication (`IntegrationEvent`):** Exact delivery repeats and stale older timestamps exit before touching Zoho Books or Zoho CRM APIs (`0` external calls on duplicate webhooks).
3. **CRM Drift Guard (`isCrmMetricsDrifted`):** Scheduled reconciliation reads `GET /crm/v7/Deals/{id}` and skips `PUT /crm/v7/Deals/{id}` completely whenever local financial state did not change and normalized CRM integration fields already match (`0` CRM `PUT` calls on idle demo polling).
4. **No Blind Mutating Retries:** `zohoHttpClient` sets `retryTransient: false` on `POST` and `PUT` calls and limits transient retries strictly to idempotent `GET` lookups (`maxTransientRetries: 2`).
5. **Advisory Locking Across Workers:** `pg_advisory_xact_lock` + `OutboxEvent` leases prevent two workers from redundantly syncing the same entity simultaneously.

### Estimated Daily Quota Impact (Illustrative Scale Estimate)

- Assuming `20` active Deals reconciled every `5 minutes` (`288` polls/day), an **estimate** of unchanged reconciliation polls with drift checks (~`5` GET calls per Deal per poll) equals `20 * 5 * 288 = 28,800` Books `GET` calls/day, which could strain lower-tier Zoho Books API daily limits.
- **Optimization Recommendation for Production:** Set `BOOKS_RECONCILIATION_INTERVAL_MS=900000` (15 minutes) or `1800000` (30 minutes) once live webhooks are active, and filter `listInvoices` / `listCustomerPayments` using `last_modified_time` or only re-verify individual open/unsettled invoices instead of re-fetching settled historical invoices on every tick.
