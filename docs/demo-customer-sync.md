# Demo Customer Synchronization Report (`TASK 011`)

- **Executed At (UTC):** `2026-11-28T10:39:08Z`
- **Target CRM Account:** `8626000000266001` (`Complyance Demo Technologies`)
- **Target CRM Contact:** `8626000000267001` (`Alex Morgan`)
- **Zoho Books Organization:** `170000552713` (UAE / `AED`)
- **Deterministic Idempotency Key:** `books-customer:170000552713:8626000000266001`

---

## 1. Pre-Flight Verification

- **Correlation ID:** `task011-preflight-1a94caa1-474d-498c-b671-fc49663c1815`

| Check | Expected | Observed Result | Status |
| --- | --- | --- | --- |
| Zoho CRM OAuth connection | `ACTIVE` | `id=cmx07pi720001ud4cc6arv23e`, `status=ACTIVE` | PASS |
| Zoho Books OAuth connection | `ACTIVE` for Org `170000552713` | `id=cmx07quu20003ud4cv7k2y5sc`, `status=ACTIVE`, `organizationId=170000552713` | PASS |
| CRM demo verification | All checks passing | `crmVerificationOverallPassed=true`, Account `8626000000266001`, Contact `8626000000267001`, `hasTRN=false` | PASS |
| Books existing customer search | Zero matching customers | `booksSearchByName=[]`, `booksSearchByEmail=[]`, `booksTotalCustomersCount=0` | PASS |
| PostgreSQL `Customer` mapping | None (`null`) | `null` | PASS |
| PostgreSQL `OutboxEvent` / lease | No `UNKNOWN`, `PROCESSING`, or active lock | `null` | PASS |

---

## 2. Live Execution Result

- **Command:** `npm run sync:demo-customer -- --execute`
- **Correlation ID:** `6c3213c6-b6e7-4ab9-ad88-eede45d1c118`
- **Outcome:** `CREATED` (`creationOutcome: "CREATED"`)
- **PostgreSQL `Customer.id`:** `cmx0a2orw0006ud5827ivlnwl` (`matchingStatus: MATCHED`, `matchedAt: 2026-11-28T10:39:08.778Z`)
- **Zoho Books `contact_id`:** `12406000000009002`
- **PostgreSQL `OutboxEvent.id`:** `cmx0a2m2e0000ud58p6t1wa4z` (`status: COMPLETED`, `attempts: 1`, `lockedBy: null`, `processedAt: 2026-11-28T10:39:08.808Z`)

No Sales Orders, Invoices, Payments, or additional Books customers were created.

---

## 3. Post-Flight Verification & Idempotent Dry-Run Reuse

### 3.1 Read-Back Verification (`GET /books/v3/contacts/12406000000009002`)

- **Post-Flight Correlation ID:** `task011-postflight-e1766a33-2461-4aac-a1d0-70c9233bddf5`

| Field / Invariant | Expected | Observed | Status |
| --- | --- | --- | --- |
| Contact ID | Created ID | `12406000000009002` | PASS |
| Contact Name | `Complyance Demo Technologies` | `Complyance Demo Technologies` | PASS |
| Contact Type | `customer` | `customer` | PASS |
| Currency | `AED` | `AED` | PASS |
| Primary Contact | `Alex Morgan` | `Alex Morgan` (`contactPersonsCount=1`, email & phone present) | PASS |
| CRM Account Mapping | `8626000000266001` ↔ `12406000000009002` | `Customer.crmCustomerId=8626000000266001`, `zohoContactId=12406000000009002`, `matchingStatus=MATCHED` | PASS |
| Tax Registration Number | Not fabricated (`null`) | `taxId=null`, `hasTaxId=false` | PASS |
| Books Organization ID | `170000552713` | `170000552713` | PASS |

### 3.2 Subsequent Dry-Run Re-Execution

- **Dry-Run Correlation ID:** `task011-dryrun-reuse-4d15f092-82fe-4880-89fa-ac02a839c4bc`
- **Result:** `outcome: "EXISTING_MAPPING"`, `creationOutcome: "NOT_ATTEMPTED"`, `zohoContactId: "12406000000009002"`, `matchingStatus: "MATCHED"`, `POST` calls = `0`.

---

## 4. Sanitized API Call Audit (`ApiLog`)

Total logged API calls across live creation (`6c3213c6-b6e7-4ab9-ad88-eede45d1c118`), post-flight read-back (`task011-postflight-e1766a33-2461-4aac-a1d0-70c9233bddf5`), and dry-run reuse (`task011-dryrun-reuse-4d15f092-82fe-4880-89fa-ac02a839c4bc`): **7 total (`1 POST`, `6 GET`)**.

Secret/token/PII scan across logged `ApiLog` payloads (`Zoho-oauthtoken`, demo email, demo phone): **0 leaks detected (`piiOrTokenLeakDetected: false`)**.

| # | Phase | Correlation ID | Provider | Method | Endpoint | HTTP | Duration (ms) | Retries | Idempotency Key |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Execution | `6c3213c6-b6e7-4ab9-ad88-eede45d1c118` | `CRM` | `GET` | `/crm/v7/Contacts/8626000000267001` | 200 | 929 | 0 | — |
| 2 | Execution | `6c3213c6-b6e7-4ab9-ad88-eede45d1c118` | `CRM` | `GET` | `/crm/v7/Accounts/8626000000266001` | 200 | 252 | 0 | — |
| 3 | Execution | `6c3213c6-b6e7-4ab9-ad88-eede45d1c118` | `ZOHO_BOOKS` | `GET` | `/books/v3/contacts?organization_id=170000552713&per_page=200&contact_type=customer&search_text=Complyance+Demo+Technologies` | 200 | 174 | 0 | — |
| 4 | Execution | `6c3213c6-b6e7-4ab9-ad88-eede45d1c118` | `ZOHO_BOOKS` | `POST` | `/books/v3/contacts?organization_id=170000552713` | 201 | 391 | 0 | `books-customer:170000552713:8626000000266001` |
| 5 | Execution (confirm) | `6c3213c6-b6e7-4ab9-ad88-eede45d1c118` | `ZOHO_BOOKS` | `GET` | `/books/v3/contacts/12406000000009002?organization_id=170000552713` | 200 | 271 | 0 | — |
| 6 | Post-flight | `task011-postflight-e1766a33-2461-4aac-a1d0-70c9233bddf5` | `ZOHO_BOOKS` | `GET` | `/books/v3/contacts/12406000000009002?organization_id=170000552713` | 200 | 792 | 0 | — |
| 7 | Dry-run reuse | `task011-dryrun-reuse-4d15f092-82fe-4880-89fa-ac02a839c4bc` | `ZOHO_BOOKS` | `GET` | `/books/v3/contacts/12406000000009002?organization_id=170000552713` | 200 | 229 | 0 | — |
