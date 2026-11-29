# Complyance CRM ↔ Zoho Books Integration Platform

End-to-end financial integration platform connecting **Zoho CRM (UAE)** and **Zoho Books (UAE)** with idempotent Sales Order & milestone billing workflows, payment allocation tracking, HMAC-verified Books reverse sync, scheduled reconciliation, redacted API audit logging, and an operational React dashboard.

---

## 1. Problem Statement & Architecture

Sales teams manage deals in Zoho CRM (`Closed Won`), while finance issues Sales Orders, milestone invoices (`50% Signing / 30% Go-live / 20% 90 days post Go-live`), and customer payment allocations in Zoho Books. Without strict reliability boundaries, retries and out-of-order webhooks cause duplicate orders/invoices, floating-point rounding drift, stale overrides, and exposed credentials.

```mermaid
flowchart LR
  CRM["Zoho CRM (UAE)"]
  FE["Frontend Dashboard (React + Vite)"]
  API["Backend Express API (Modular Monolith)"]
  PG[("PostgreSQL (Prisma ORM)")]
  REDIS[("Redis + BullMQ Scheduler")]
  WORKER["Background Worker (worker.ts)"]
  BOOKS["Zoho Books (UAE / Org 170000552713)"]

  CRM -->|"Closed Won & Deal/Account Read"| API
  CRM -->|"Deal Lifecycle Webhooks (/zoho-crm)"| API
  FE -->|"Overview / Deals / Collections / Logs"| API
  API -->|"Domain State, OutboxEvent, ApiLog, OAuth"| PG
  PG --> REDIS
  REDIS -->|"Triggers Due Milestones, UNKNOWN Recovery & Reconcile"| WORKER
  WORKER -->|"Forward & Reverse Sync"| BOOKS
  BOOKS -->|"Webhooks (HMAC-SHA256 /zoho-books)"| API
  API -->|"Forward Sync + Read-Back Confirm"| BOOKS
  WORKER -->|"Integration-Owned Fields Only"| CRM
```

For expanded diagrams, see [docs/architecture.md](docs/architecture.md) and [docs/sequence-diagrams.md](docs/sequence-diagrams.md).

---

## 2. End-to-End Integration Sequence

```mermaid
sequenceDiagram
  autonumber
  participant CRM as Zoho CRM (UAE)
  participant SVC as Sync & Milestone Services
  participant DB as PostgreSQL (Outbox & Locks)
  participant BOOKS as Zoho Books (UAE)
  participant REV as Reverse Sync / Reconciliation

  SVC->>CRM: GET /crm/v7/Deals/{id} + Products
  SVC->>DB: Verify Customer & ProductMapping + acquire pg_advisory_xact_lock
  SVC->>DB: Persist write-ahead OutboxEvent (outcome=UNKNOWN)
  SVC->>BOOKS: POST /books/v3/salesorders (retryTransient=false)
  BOOKS-->>SVC: 201 Created -> GET read-back confirm
  SVC->>DB: Persist SalesOrder + 50/30/20 Milestones & scheduled OutboxEvents
  SVC->>BOOKS: POST /books/v3/invoices (reference_number=<dealId>-SIGNING)
  SVC->>BOOKS: POST /books/v3/customerpayments (mark sent if draft -> read-back)
  BOOKS->>REV: Webhook (HMAC-SHA256) or 300s Reconciliation Poll
  REV->>BOOKS: Authoritative GET invoices + customerpayments
  REV->>DB: Apply Invoice / Payment / PaymentAllocation updates
  REV->>CRM: PUT /crm/v7/Deals/{id} (Integration-owned metrics only when drifted)
```

---

## 3. Tech Stack & CRM Selected

- **CRM Selected:** **Zoho CRM (UAE)** (`www.zohoapis.ae/crm/v7`) integrated with **Zoho Books (UAE)** (`www.zohoapis.ae/books/v3`) using custom OAuth2 + REST clients (no Zapier, Make, n8n, Zoho Flow, or built-in CRM–Zoho connectors).
- **Backend API & Worker:** Node.js >= 20, Express, TypeScript, Prisma ORM (`Prisma.Decimal`), Zod, BullMQ (`ioredis`)
- **Database & Queue:** PostgreSQL 16, Redis 7
- **Frontend Console:** React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui-compatible primitives, Lucide icons
- **Testing:** Vitest, Supertest
- **Deployment:** Docker Compose (`docker-compose.prod.yml`), AWS EC2, Nginx, Caddy HTTPS reverse proxy (`https://13.127.249.240.nip.io`)

---

## 4. Field Mapping & Ownership Boundaries

See [docs/field-mapping.md](docs/field-mapping.md) for the complete field dictionary.

### Data Ownership Rules
- **CRM-Owned (never overwritten by integration):** `Account_Name`, `Deal_Name`, `Stage`, `Amount`, `Closing_Date`, `Go_live_date`, `Contact_Name`, `Description`, `Billing_*`
- **Books-Owned Financial Truth (always fetched via `GET`):** Official invoice numbers (`INV-*`), invoice status (`draft`, `sent`, `overdue`, `partially_paid`, `paid`, `void`), `balance`, payment IDs/numbers, and invoice allocations
- **Integration-Owned CRM Deal Fields (`Books / DB -> CRM`):** Written only on forward sync or metric drift

| CRM Field | PostgreSQL | Zoho Books Field | Owning System | Data Direction | Rule |
|---|---|---|---|---|---|
| `Accounts.id` | `Customer.crmCustomerId` | Lookup correlation key | Zoho CRM | `CRM → DB` | Matched first via DB mapping |
| `Accounts.TRN` / `Account_Name` | `Customer.taxId`, `companyName`, `name` | `contacts.contact_name`, `company_name` | Zoho CRM | `CRM → DB → Books` | Exact TRN -> normalized name ambiguity check |
| `Products.Product_Code` (`COMPLY-*`) | `ProductMapping.crmProductId` | `ProductMapping.zohoItemId` | Zoho CRM / Config | `CRM → DB → Books` | Explicit active SKU + exact price match required |
| `Deals.Amount` + Tax Mode | `SalesOrder.subtotalAmount`, `totalAmount` | `salesorders.reference_number = crmDealId` | Zoho CRM (subtotal) / Books (SO) | `CRM → DB → Books` | `NATIVE_UAE_VAT` (5% `tax_id`) or `DEMO_SIMULATED_VAT` (non-tax line item) |
| `Deal.goLiveDate` (`50/30/20`) | `Milestone` + `OutboxEvent` | `invoices.reference_number = <dealId>-<TYPE>` | Integration / Books | `DB → Books` | `SIGNING` (50%), `GO_LIVE` (30% on go-live), `FINAL` (20% `+90` UTC days) |
| `CustomerPayment` allocations (`Deals.*` metrics) | `Payment` + `PaymentAllocation` | `invoices.*`, `customerpayments.*` | Zoho Books (truth) / Integration (CRM metrics) | `Books → DB → CRM` | Sums `PaymentAllocation.allocatedAmount` per deal; writes `Total_Collected`, `Unpaid_Invoiced_Amount`, `Overdue_Amount`, `Invoiced_Percentage`, `Collected_Percentage`, `next_due_date`, `last_synced_at` |

---

## 5. Setup, Environment Variables & Zoho OAuth (UAE)

### Local Prerequisites
- Node.js `>= 20` and npm `>= 10`
- Docker and Docker Compose (PostgreSQL 16 + Redis 7)

### Install & Configure
```bash
npm install
npm run prisma:generate
cp .env.example .env
```

Configure `.env` (never commit real secrets or `.env.prod`):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (`postgresql://postgres:...@localhost:5432/complyance_dev?schema=public`) |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL` | Redis target for BullMQ worker (`localhost:6379`) |
| `INTERNAL_API_KEY` | Bearer / `x-api-key` required for `/api/oauth/*`, `/api/connectivity/*`, `/api/finance/events/:id/retry`, `/api/finance/deals/:crmDealId/resolve-hold`, `/api/webhooks/reconcile/zoho-books` |
| `OAUTH_ENCRYPTION_KEY` | 32-byte encryption key (`openssl rand -hex 32`) for AES-256-GCM token storage |
| `ZOHO_REGION`, `ZOHO_ACCOUNTS_URL`, `ZOHO_CRM_API_URL`, `ZOHO_BOOKS_API_URL` | Zoho UAE endpoints (`ae`, `accounts.zoho.ae`, `www.zohoapis.ae/crm/v7`, `www.zohoapis.ae/books/v3`) |
| `ZOHO_CRM_CLIENT_ID`, `ZOHO_CRM_CLIENT_SECRET`, `ZOHO_CRM_REDIRECT_URI` | Separate Zoho CRM OAuth app credentials |
| `ZOHO_BOOKS_CLIENT_ID`, `ZOHO_BOOKS_CLIENT_SECRET`, `ZOHO_BOOKS_REDIRECT_URI`, `ZOHO_BOOKS_ORGANIZATION_ID` | Separate Zoho Books OAuth credentials & Org ID (`170000552713`) |
| `DEMO_TAX_MODE` | `NATIVE_UAE_VAT` (default) or `DEMO_SIMULATED_VAT` (required for VAT-disabled demo org `170000552713`) |
| `ZOHO_BOOKS_WEBHOOK_SECRET`, `CRM_WEBHOOK_SECRET` | HMAC-SHA256 / secret tokens for `/api/webhooks/zoho-books` & `/api/webhooks/zoho-crm` |
| `BOOKS_RECONCILIATION_INTERVAL_MS`, `API_LOG_RETENTION_DAYS` | Scheduled reconciliation poll interval (default `300000` ms) and `ApiLog` pruning window (`90` days) |
| `VITE_API_BASE_URL` | API base URL for Vite frontend (`http://localhost:4000` locally, `/` in prod Nginx proxy) |

### Infrastructure, Migration & OAuth Setup
```bash
npm run docker:up
npm run prisma:migrate
npm run dev
```
Authorize both UAE OAuth clients with `Authorization: Bearer <INTERNAL_API_KEY>`:
- `GET /api/oauth/crm/authorize` -> `/api/oauth/crm/callback`
- `GET /api/oauth/zoho-books/authorize` -> `/api/oauth/zoho-books/callback`
- Verify via `GET /api/oauth/connections` and `GET /api/connectivity/zoho` (or `npm run verify:zoho`)

---

## 6. Reliability, Domain Rules & Dashboard Design

- **Idempotency & Crash Recovery:** Every mutating Zoho Books service (`customerSyncService`, `salesOrderSyncService`, `milestoneInvoiceService`, `paymentSyncService`) acquires a PostgreSQL transaction advisory lock (`pg_advisory_xact_lock`) + leased `OutboxEvent` row keyed deterministically (`books-customer:<orgId>:<crmAccountId>`, `books-salesorder:<orgId>:<crmDealId>`, `books-invoice:<orgId>:<crmDealId>:<MILESTONE>`, `books-payment:<orgId>:<zohoInvoiceId>:<seq>`), writes `payload.outcome = 'UNKNOWN'` **before** `POST` (`retryTransient: false`), reconciles via `GET` searches on uncertain failures (`outboxRecoveryService`), and refuses duplicate `POST` calls while `UNKNOWN` remains unresolved.
- **Customer Matching Rules:**
  1. Existing verified `Customer.zohoContactId` mapping -> `GET` confirm (`EXISTING_MAPPING`)
  2. Exact normalized `taxId` match (`MATCHED_BY_TAX_ID`, or `AMBIGUOUS_MANUAL_RESOLUTION` if `> 1`)
  3. Normalized `companyName` / `contactName` candidate search (`CANDIDATE_MATCH_MANUAL_RESOLUTION` if 1, `AMBIGUOUS_MANUAL_RESOLUTION` if `>= 2`; **email is not used as an auto-match tiebreaker**, so multiple candidates always persist `CustomerMatchStatus.AMBIGUOUS` + `CustomerMatchCandidate` rows without auto-creating)
  4. Auto-create in Books only when `0` candidates exist
- **Product Mapping Rules:** Explicit active `ProductMapping` (`crmProductId -> zohoItemId`) with exact `rate == Deal.Amount` verification. Unmapped (`COMPLY-UNMAPPED-V2-014`), inactive, or price-mismatched SKUs fail closed (`BLOCKED_UNMAPPED_ITEM` / `BLOCKED_PRODUCT_MAPPING`).
- **Milestone & Invoice Lifecycle (`50/30/20`):** `Signing (50%)` eligible immediately on SO sync; `Go-live (30%)` scheduled in PostgreSQL `OutboxEvent` at `Go_live_date`; `Final (20%)` scheduled at `Go_live_date + 90` UTC calendar days (`date.getUTCDate() + 90` arithmetic with penny remainder on Final). Unpaid milestone invoices remain `DRAFT` unless payment recording marks `draft -> sent`, past contractual `dueDate` values are preserved in PostgreSQL while Books `due_date` is clamped `>= date`, and historical V2 setup jobs carry `manualExecutionOnly: true` so unscoped worker sweeps cannot fire them automatically.
- **Payment Reconciliation & Reverse Sync:** Verifies `X-Zoho-Webhook-Signature` HMAC-SHA256 over sorted query params + `req.rawBody`, deduplicates `IntegrationEvent`s (`DUPLICATE_EVENT` / `STALE_EVENT`), fetches authoritative Books `GET` records, handles partial/full/multi-deal `PaymentAllocation`, `VOID`, `404 DELETED` (non-resurrecting), and `UNAPPLIED` payments, and executes scheduled drift checks every 5 minutes.
- **API Logs & Collections Dashboard (`#overview`, `#deals`, `#collections`, `#logs`, `#deal/:id`):** Shows real-time KPIs, `DEMO_SIMULATED_VAT` disclosure, `zohoQuotaGuard` circuit state, 5-bucket customer Collections Aging (`Current`, `1–30`, `31–60`, `61–90`, `90+` computed strictly on unpaid `balanceDue` excluding `VOID`/`DELETED`/`FAILED`), deal-filtered redacted `ApiLog` viewer, and `INTERNAL_API_KEY`-protected event retry & `ON_HOLD` deal resolution.

---

## 7. Seven Assignment Scenario Answers

Full implementation details live in [docs/assignment-scenario-answers.md](docs/assignment-scenario-answers.md):

1. **Zoho Books unavailable 6 hours at month-end:** Mutating `POST`s use `retryTransient: false` + write-ahead `OutboxEvent` (`outcome = 'UNKNOWN'`). Queued `Closed Won` syncs back off exponentially (`60s`–`3600s`, up to `12` attempts) and scheduled invoices stay `PENDING` in PostgreSQL (`nextRetryAt <= now()`), while `zohoQuotaGuard` pauses automated worker ticks on `429`/quota exhaustion. Once restored, `forward-unknown-outbox-recovery` reconciles `UNKNOWN` rows via `GET` search before any retry, and `milestone-invoice-scheduler` + `books-reconciliation-scheduler` catch up safely without duplicates.
2. **Deal reopened after first invoice:** `dealLifecycleService.evaluateAndHandleCrmDealChange` (via `POST /api/webhooks/zoho-crm` or scheduled drift check) detects `Stage !== 'Closed Won'`, preserves existing invoices/payments intact, transitions `Deal.integrationStatus = ON_HOLD`, pauses future scheduled `OutboxEvent`s, and blocks new milestone invoicing until an operator calls `POST /api/finance/deals/:crmDealId/resolve-hold`.
3. **Contract amount changes after Sales Order creation:** `dealLifecycleService` detects `crmAmount !== Deal.dealValue`, leaves issued invoices/payments untouched, places the Deal `ON_HOLD`, pauses pending future milestones so they cannot issue at stale amounts, and requires explicit operator amendment resolution (`/resolve-hold`). (Automatic Books SO amendment `PUT` is intentionally not performed silently.)
4. **Three duplicate Closed Won events arriving out of order with an earlier stage change:** Forward calls serialize on `pg_advisory_xact_lock` + leased `OutboxEvent` (`crm-closed-won:<dealId>` / `books-salesorder:<orgId>:<dealId>`) and return `EXISTING_MAPPING` / `DUPLICATE_EVENT` (`0` extra `POST`s). If an earlier stage change (`Stage !== 'Closed Won'`) placed the Deal `ON_HOLD` (or arrives out of order with `Closed Won`), `closedWonSyncService.enqueueClosedWonDeal` detects `ON_HOLD` / existing `SalesOrder` (`ALREADY_SYNCED_OR_ON_HOLD`) and refuses duplicate Sales Order creation until operator resolution. Inbound Books webhooks also deduplicate via `IntegrationEvent` (`DUPLICATE_EVENT`), reject older timestamps (`STALE_EVENT`), keep `DELETED` invoices deleted, and auto-fetch missing invoices when payment events arrive first.
5. **Invoice voided and reissued:** Webhook/reconciliation marks the voided invoice `InvoiceStatus.VOID` (`Milestone.invoiceStatus = VOID`, `balanceDue = 0.00`), immediately excluding it from `total_invoiced` and collections aging. When a replacement invoice (`<dealId>-SIGNING` under the SO) appears in Books, reconciliation inserts it, re-links the milestone, and restores metrics. (Re-issuance requires a distinct key/manual Books invoice because the completed original `OutboxEvent` guards against accidental double-invoicing.)
6. **One payment allocated across two invoices/deals:** `Payment` stores the gross receipt while `PaymentAllocation` tracks per-invoice slices (`@@unique([paymentId, invoiceId])`). `computeDealFinancialMetrics` sums only allocations belonging to each Deal's invoices, `reverseSyncService` resolves **all** owning Deals synchronously via `resolveAllOwningGraphs` / `runScheduledReconciliation`, and Dashboard totals sum without double-counting.
7. **Daily API limit reached:** `zohoHttpClient` handles transient `429`/`Retry-After` on `GET` (`max 2` retries), while persistent rate-limit/daily-quota exhaustion trips `zohoQuotaGuard` (`system:quota-circuit:<provider>` in PostgreSQL), pausing BullMQ schedulers until `resetAt`, surfacing a banner on `#overview`, keeping `IntegrationEvent`s retryable (`FAILED`), and skipping CRM `PUT` calls whenever metrics have not drifted (`isCrmMetricsDrifted`).

---

## 8. Running Tests & Quality Checks

All automated Vitest tests use mocked Zoho APIs / repositories and perform **zero** live CRM or Books writes:

```bash
npm run typecheck
npm run build
npm test
npm run prisma:validate
```

---

## 9. Demo Accounts, 20-Scenario Dataset & Walkthrough

### Preserved Live Production Demo Deals (Untouched)
1. **Original Demo Deal (`8626000000268001`):** `Complyance Demo Technologies` (`8626000000266001` / Contact `8626000000267001` ↔ Books `12406000000009002`), SKU `COMPLY-DEMO-ERP-001` (`12406000000006149`), `SO-00001` (`12406000000006171`), Signing `INV-000001` (`12406000000006180`, `AED 63,000`), `PAY-1` (`12406000000006195`, `AED 20,000`, remaining `AED 43,000`), future `GO_LIVE` (`2026-12-15`) & `FINAL` (`2027-03-15`).
2. **Dual-Invoice Demo Deal (`8626000000271003`):** `Complyance Dual-Invoice Sandbox LLC` (`8626000000264008` / Contact `8626000000268011` ↔ Books `12406000000006216`), `SO-00002` (`12406000000009030`, `OPEN`), `INV-000002` (`12406000000006227`, `SIGNING` `AED 63,000`), `INV-000003` (`12406000000009047`, `GO_LIVE` `AED 37,800`, `DRAFT`), `PAY-2` (`12406000000006252`, `AED 10,000`), `80.00%` invoiced with `FINAL` (`AED 25,200`) scheduled `2027-01-30`.

### 20-Scenario V2 Demo Dataset (`COMPLYANCE_DEMO_SEED_V2` — 15 Customers, 18 Products, 20 Deals)

Defined in [`DEMO_DEALS_V2`](backend/src/modules/demo/demoDatasetV2.ts) and executed via `seed:demo-dataset` + `sync:demo-dataset`:

| # | Scenario Code | Deal Key | Customer (`cust-v2-*`) | SKU (`unitPrice` AED) | Books Disposition & Verification Target |
|---|---|---|---|---|---|
| `S01` | `S01_CLOSED_WON_NO_SO` | `deal-v2-01` | Crescent Dune Logistics LLC (`01`) | `COMPLY-V2-ERP-080K` (`80,000`) | `PENDING_NO_SO` (staged in CRM, 0 SOs) |
| `S02` | `S02_CLOSED_WON_WITH_SO` | `deal-v2-02` | Palm Horizon Retail Group (`02`) | `COMPLY-V2-ERP-100K` (`100,000`) | `CREATE_BOOKS_SO` + scheduled milestones (0% invoiced) |
| `S03` | `S03_SIGNING_INVOICE_CREATED` | `deal-v2-03` | Albatross Maritime Services FZCO (`03`) | `COMPLY-DEMO-ERP-001` (`120,000`) | `CREATE_BOOKS_SO` + `SIGNING` (`63,000`) |
| `S04` | `S04_PARTIALLY_INVOICED_DEAL` | `deal-v2-04` | Oasis Grid Infrastructure PJSC (`04`) | `COMPLY-V2-ERP-200K` (`200,000`) | `CREATE_BOOKS_SO` + `SIGNING` (`105,000`, 50% invoiced) |
| `S05` | `S05_FULLY_INVOICED_DEAL` | `deal-v2-05` | Falcon Crest Healthcare Solutions (`05`) | `COMPLY-V2-ERP-150K` (`150,000`) | Historical go-live `2026-08-20` (`manualExecutionOnly`); all 3 milestones (100% invoiced) |
| `S06` | `S06_PARTIALLY_PAID_INVOICE` | `deal-v2-06` | Red Sand Hospitality Holdings (`06`) | `COMPLY-DEMO-ERP-001` (`120,000`) | `CREATE_BOOKS_SO` + `SIGNING` (`63,000`) + partial payment (`20,000`) |
| `S07` | `S07_FULLY_PAID_INVOICE` | `deal-v2-07` | Cedar Peak FinTech Advisors (`07`) | `COMPLY-V2-ERP-090K` (`90,000`) | `CREATE_BOOKS_SO` + `SIGNING` (`47,250`) + full payment |
| `S08` | `S08_MULTIPLE_INVOICES_ONE_DEAL` | `deal-v2-08` | Pearl Harbor Manufacturing Co (`08`) | `COMPLY-V2-ERP-100K` (`100,000`) | Historical go-live `2026-11-01` (`manualExecutionOnly`); `SIGNING` + `GO_LIVE` (80% invoiced) |
| `S09` | `S09_OVERDUE_INVOICE` | `deal-v2-09` | Skyline PropTech Operations (`09`) | `COMPLY-V2-ERP-110K` (`110,000`) | Historical go-live `2026-09-01` (`manualExecutionOnly`); unpaid overdue aging |
| `S10` | `S10_UPCOMING_MILESTONE_INVOICE` | `deal-v2-10` | Mirage Cloud Telecom LLC (`10`) | `COMPLY-V2-ERP-140K` (`140,000`) | `CREATE_BOOKS_SO` + future schedule (`BLOCKED_NOT_DUE` check) |
| `S11` | `S11_VOIDED_INVOICE` | `deal-v2-11` | Amber Freight & Customs FZ-LLC (`11`) | `COMPLY-V2-ERP-075K` (`75,000`) | `CREATE_BOOKS_SO` + `SIGNING` -> voided -> `VOID` exclusion |
| `S12` | `S12_DELETED_INVOICE` | `deal-v2-12` | Northstar Cold Chain Partners (`12`) | `COMPLY-V2-ERP-085K` (`85,000`) | `CREATE_BOOKS_SO` + `SIGNING` -> deleted -> `DELETED` non-resurrection |
| `S13` | `S13_AMBIGUOUS_CUSTOMER_MATCH` | `deal-v2-13` | Emerald Energy Engineering (`13`) | `COMPLY-V2-ERP-095K` (`95,000`) | `INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER` (`AMBIGUOUS` + candidates; blocked if `<1` Books candidates) |
| `S14` | `S14_UNMAPPED_PRODUCT` | `deal-v2-14` | Gulf Meridian Aviation Supply (`14`) | `COMPLY-UNMAPPED-V2-014` (`45,000`) | `INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT` (`BLOCKED_PRODUCT_MAPPING`) |
| `S15` | `S15_FAILED_SYNC_MANUAL_RETRY` | `deal-v2-15` | Silverline Ports & Terminals (`15`) | `COMPLY-V2-ERP-130K` (`130,000`) | `CREATE_BOOKS_SO` + `FAILED` `IntegrationEvent` retry via `POST /api/finance/events/:id/retry` |
| `S16` | `S16_DUPLICATE_CLOSED_WON_EVENT` | `deal-v2-16` | Crescent Dune Logistics LLC (`01`) | `COMPLY-V2-ERP-060K` (`60,000`) | `CREATE_BOOKS_SO` + duplicate retry -> single SO (`EXISTING_MAPPING`) |
| `S17` | `S17_OUT_OF_ORDER_EVENT` | `deal-v2-17` | Palm Horizon Retail Group (`02`) | `COMPLY-V2-ERP-070K` (`70,000`) | `CREATE_BOOKS_SO` + `SIGNING` + stale webhook -> `STALE_EVENT` |
| `S18` | `S18_PAYMENT_ACROSS_MULTIPLE_INVOICES` | `deal-v2-18` | Albatross Maritime Services FZCO (`03`) | `COMPLY-V2-ERP-160K` (`160,000`) | `CREATE_BOOKS_SO` + `SIGNING` + combined Books payment split across `S03` & `S18` |
| `S19` | `S19_PAYMENT_REVERSAL_OR_UNAPPLIED` | `deal-v2-19` | Oasis Grid Infrastructure PJSC (`04`) | `COMPLY-V2-ERP-115K` (`115,000`) | `CREATE_BOOKS_SO` + `SIGNING` + payment voided/unapplied -> restored balance |
| `S20` | `S20_HEALTHY_FULLY_SYNCHRONIZED_DEAL` | `deal-v2-20` | Falcon Crest Healthcare Solutions (`05`) | `COMPLY-V2-ERP-180K` (`180,000`) | Historical go-live `2026-08-01` (`manualExecutionOnly`); 100% invoiced & settled |

### CLI Dry-Run & Demo Walkthrough
See [docs/demo-walkthrough.md](docs/demo-walkthrough.md) for the complete 11-step demo walkthrough and recording checklist:

```bash
npm run verify:demo-crm
npm run seed:demo-dataset -- --offline
npm run seed:demo-dataset
npm run sync:demo-dataset -- --sync-mappings --dry-run
npm run sync:demo-dataset -- --sync-customers --dry-run
npm run reconcile:books
```

---

## 10. Known Limitations

1. **UAE VAT Disabled in Demo Org (`DEMO_SIMULATED_VAT`):** Zoho Books UAE organization `170000552713` has VAT disabled (`is_tax_enabled: false`, `taxes: []`) and no genuine TRN. Therefore, genuine UAE statutory 5% VAT (`tax_id`) cannot be applied in Books without fabricating a TRN. Live transactions run explicitly in `DEMO_SIMULATED_VAT`, where `actualTaxAmount` is `AED 0.00` and the `AED 6,000.00` (5%) line item is explicitly disclosed across API, CRM, Books `notes`/`terms`, and UI as **Demo-only non-tax simulation (not statutory UAE VAT and not a UAE Tax Invoice)**.
2. **Production Deployment & V2 Execution State:** The live production dashboard and API are hosted at `https://13.127.249.240.nip.io` with preserved deals `8626000000268001` and `8626000000271003`. Bulk V2 dataset live CRM/Books mutations are safeguarded behind explicit per-deal CLI controls (`--execute`) and must be executed directly on the EC2 host (`ubuntu@ip-172-31-13-221:~/comply`).
3. **Manual Financial Safeguards:** Automatic Books SO line amendment (`Deal` amount change after SO creation) and automatic invoice voiding (`Deal` reopen) intentionally require operator action via `ON_HOLD` resolution rather than silent remote writes.

---

## 11. Deployment & Reviewer Instructions (EC2 / Docker Compose)

- Production Compose stack: [`docker-compose.prod.yml`](docker-compose.prod.yml) (`postgres`, `redis`, `migrate`, `backend`, `worker`, `frontend`, `caddy`)
- EC2 bootstrap & SSM guide: [`infrastructure/ec2/README.md`](infrastructure/ec2/README.md)
- Zero-cost alternative: [`docs/zero-cost-deployment.md`](docs/zero-cost-deployment.md)

```bash
# On EC2 (~/comply) — do not overwrite .env.prod or docker-compose.prod.yml
git pull origin main
docker compose -f docker-compose.prod.yml --env-file .env.prod build
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --force-recreate frontend
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
```

### Reviewer Access (No Public Credentials)
- **Dashboard:** `https://13.127.249.240.nip.io` (`#overview`, `#deals`, `#collections`, `#logs`, `#deal/8626000000271003`)
- **Health Check:** `GET https://13.127.249.240.nip.io/health`
- **Operator Actions:** Authorized endpoints (`/api/finance/events/:id/retry`, `/api/finance/deals/:crmDealId/resolve-hold`, `/api/webhooks/reconcile/zoho-books`, `/api/oauth/*`, `/api/connectivity/zoho`) require `INTERNAL_API_KEY` supplied at runtime (never stored in frontend JS or repository files).

---

## 12. Security & Documentation Index

- **Zero Browser Secrets & Redacted Telemetry:** `INTERNAL_API_KEY` and OAuth credentials never enter Vite bundles; `ApiLog` and `IntegrationEvent` scrub headers, tokens, secrets, emails, phones, and tax IDs ([docs/security-and-reliability.md](docs/security-and-reliability.md)).
- [docs/architecture.md](docs/architecture.md) · [docs/sequence-diagrams.md](docs/sequence-diagrams.md) · [docs/field-mapping.md](docs/field-mapping.md) · [docs/assignment-scenario-answers.md](docs/assignment-scenario-answers.md) · [docs/milestone-scheduling.md](docs/milestone-scheduling.md) · [docs/books-webhooks-and-reconciliation.md](docs/books-webhooks-and-reconciliation.md) · [docs/scenario-verification-matrix.md](docs/scenario-verification-matrix.md) · [docs/api-efficiency-report.md](docs/api-efficiency-report.md) · [docs/demo-walkthrough.md](docs/demo-walkthrough.md)

---

## 13. Phase 3 & Phase 4 Specifications, Scenarios & Measured API Call Counts

### Financial Metric & Collections Aging Definitions
- **Deal Metrics (`computeDealFinancialMetrics` in `backend/src/modules/payments/paymentSyncService.ts`):**
  - Excludes `VOID`, `DELETED`, and `FAILED` invoices; sums only `PaymentAllocation.allocatedAmount` from non-`VOID` payments (unapplied `UNAPPLIED` payments never count as deal collections).
  - `Invoiced % = totalInvoiced / salesOrderTotal * 100` (`0.00` when `salesOrderTotal <= 0`).
  - `Collected % = totalCollected / salesOrderTotal * 100` (`0.00` when `salesOrderTotal <= 0`).
  - `Unpaid Invoiced = totalInvoiced - totalCollected`.
  - `Uninvoiced = max(0, salesOrderTotal - totalInvoiced)`.
  - `Outstanding Invoice Count` counts active invoices with `invUnpaid > 0`; `Next Due Date` uses the earliest open invoice due date (or next `NOT_INVOICED` milestone due date if none are open).
  - Simulated non-tax charges (`DEMO_SIMULATED_VAT`) are separated from `actualTaxAmount` and never labeled as statutory UAE VAT.
- **Collections Aging (`computeCollectionsAging` in `backend/src/modules/finance/dashboardService.ts`):**
  - Uses remaining `balanceDue` (excluding `VOID`, `DELETED`, `FAILED`, and `balanceDue <= 0`) across 5 UTC day buckets: `Current` (`<= 0d`), `1–30d`, `31–60d`, `61–90d`, `90+d`.
  - Exposes customer name, `collectionStatus` (`CURRENT` / `OVERDUE` / `CRITICAL_90_PLUS`), related CRM deals + Sales Order references, invoice references, original amount, `collectedAmount`, `unpaidBalance`, due date, days overdue, and `oldestUnpaidInvoice`.

### Recovery, Quota & Seven Assignment Scenarios
Implemented across `closedWonSyncService.ts`, `dealLifecycleService.ts`, `reverseSyncService.ts`, `outboxRecoveryService.ts`, `zohoQuotaGuard.ts`, and `zohoHttpClient.ts` (verified via automated tests in `tests/phase3And4Assignment.test.ts` with mocked Zoho HTTP/DB repositories):
1. **6-Hour Books Outage at Month-End:** `POST /api/webhooks/zoho-crm` enqueues `CRM_DEAL_CLOSED_WON_SYNC` (`HTTP 202`) without blocking CRM; outages schedule bounded exponential backoff (`60s`–`3600s`, up to `12` attempts) in `OutboxEvent` and resume cleanly once Books recovers with zero duplicate SO/invoices.
2. **Deal Reopened After First Invoice:** Preserves issued invoices/payments, places deal `ON_HOLD` and future milestones on hold (`OutboxEvent -> FAILED`), and blocks future invoicing until operator resolution (`APPROVE_CONTINUATION` or `CANCEL_FUTURE_MILESTONES`).
3. **Deal Amount Changed After SO Creation:** Computes `amountDelta` and `affectedUninvoicedAmount`, holds future milestones (`ON_HOLD`), preserves original SO/issued invoices, and supports controlled `APPROVE_CONTINUATION` with `revisedSubtotalAmount` updating only `NOT_INVOICED` milestones under existing idempotency keys.
4. **Duplicate / Out-of-Order Events & Crash Recovery:** `IntegrationEvent` + `OutboxEvent` deduplication, timestamp ordering (`STALE_EVENT`), `pg_advisory_xact_lock`, and write-ahead `UNKNOWN` reconciliation prevent duplicate writes.
5. **Invoice Voided & Reissued:** Marks voided invoice `VOID` (balance removed from active collections, history retained, stale webhooks ignored) and tracks controlled replacement invoices (`-REISSUE`) without double-counting.
6. **One Payment Across Multiple Invoices / Deals:** `resolveAllOwningGraphs` + `reconcileDealGraphInternal` allocate exact `amount_applied` per invoice/deal and exclude unapplied/reversed amounts.
7. **Daily Zoho API Limit Reached:** `zohoQuotaGuard` trips on `429` / daily limit errors, honors `Retry-After`, pauses workers (`skippedDueToQuotaPause`), prevents retry storms, surfaces quota alerts in `OverviewView`, and resumes after `resetAt`.

### Audit Logging (`ApiLog.crmDealId`)
- `ApiLog` stores both nullable `dealId` (FK to `Deal`) and `crmDealId` (migration `20261129022200_add_apilog_crm_deal_id`), populated via `runWithZohoLogContext({ crmDealId })` so initial pre-Deal CRM calls are immediately traceable and searchable in `/api/finance/logs` and Deal Detail.

### Measured API Call Counts (Controlled Test Lifecycle)
Measured from `ZohoHttpClient` -> `ApiLogWriter` entries in `tests/phase3And4Assignment.test.ts` (`NATIVE_UAE_VAT` single-deal lifecycle: `Closed Won` webhook + duplicate webhook + transient `503` retry on Books `GET /contacts` + Customer match + SO create + 3 milestone invoices + 1 payment + first reconciliation + unchanged second reconciliation):
- **Lifecycle total:** `32` external calls (`6` CRM + `26` Zoho Books; `1` transient `503` retry on `GET /books/v3/contacts`).
- **Duplicate `Closed Won` webhook:** `0` external API calls (deduplicated in PostgreSQL).
- **First reconciliation (`runScheduledReconciliation`):** `7` calls (`1` CRM `PUT` metrics update).
- **Unchanged second reconciliation:** `6` read-only Books `GET` calls, **`0` CRM `PUT` writes**, **`0` duplicate Books `POST` mutations**.
- *(Note: Counts above are from controlled automated Vitest runs with mocked Zoho HTTP responses, not live EC2 webhook execution.)*
