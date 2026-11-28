# Demo Sales Order Synchronization Report (`TASK 012`)

> **Historical Snapshot Notice:** This document records the earlier `TASK 012` pre-flight check (`2026-11-28T10:51:52Z`), before the demo executed under `DEMO_TAX_MODE=DEMO_SIMULATED_VAT`. Zoho Books UAE organization `170000552713` remains an unregistered demo organization with VAT disabled (`is_tax_enabled: false`) and no TRN (`tax_reg_no: ""`). The subsequent live demo Sales Order (`SO-00001` / `12406000000006171`) used `DEMO_SIMULATED_VAT`, recording `AED 0.00` statutory VAT (`taxAmount = 0.00`, no `tax_id`) plus an explicitly labeled non-tax service line (`Demo-only VAT simulation (not a tax)`, `AED 6,000.00`).

- **Checked At (UTC):** `2026-11-28T10:51:52Z`
- **Target CRM Deal:** `8626000000268001` (`Complyance ERP Implementation — Demo`, `Stage=Closed Won`, `Closing_Date=2026-11-28`, `Go_live_date=2026-12-15`)
- **Target CRM Account:** `8626000000266001` → Zoho Books Customer `12406000000009002`
- **Explicit Product Mapping (`ProductMapping.id=cmx0aixsl0000ud2k1akqqivv`):** `COMPLY-DEMO-ERP-001` (`CRM Product 8626000000264006`) → Books Item `12406000000006149` (`ERP Implementation Services`, `status=active`, `rate=120000`, `isActive=true`)
- **Zoho Books Organization:** `170000552713` (UAE / `AED`)
- **Deterministic Idempotency Key:** `books-salesorder:170000552713:8626000000268001`
- **Sales Order ID:** **NOT CREATED** (`BLOCKED_TAX_CONFIG` — stopped cleanly before any `POST /books/v3/salesorders`)

---

## 1. Blocker Summary

Per `TASK 012` pre-flight requirements (*"If the correct 5% VAT configuration cannot be confirmed, STOP before creating the Sales Order and report the blocker"*), execution halted **before** any write:

- `GET /books/v3/settings/taxes/preferences?organization_id=170000552713` returned:
  - `is_tax_enabled: false`
  - `tax_reg_no: ""` (`isTaxRegistered: false`)
- `GET /books/v3/settings/taxes?organization_id=170000552713&filter_by=Taxes.All` returned:
  - `taxes: []` (`availableTaxesCount: 0`)
- `GET /books/v3/items/12406000000006149?organization_id=170000552713` returned:
  - `tax_id: null`, `tax_name: null`, `tax_percentage: 0`

No 5% UAE VAT `tax_id` exists in Zoho Books organization `170000552713`, so no `tax_id` was assumed and **zero** Sales Orders were created in Zoho Books (`dbSalesOrdersCount: 0`).

### Action Required to Unblock
In Zoho Books (`complyance demo llc`, Org `170000552713`):
1. Open **Settings → Taxes → VAT Settings** and enable VAT / tax calculation (`is_tax_enabled: true`).
2. Ensure the active **UAE Standard Rate (5%)** VAT tax rate exists under **Settings → Taxes → Tax Rates**.
3. Re-run `npm run sync:demo-sales-order` (dry-run) to confirm `taxVerification.confirmed === true`, then execute `npm run sync:demo-sales-order -- --execute`.

---

## 2. Financial Breakdown (`Prisma.Decimal`)

Computed via `calculateContractTotals` (`backend/src/modules/finance/financialCalculator.ts`):

| Line / Component | Amount (`AED`) | Notes |
| --- | --- | --- |
| Unit Price × Quantity (`1` × `ERP Implementation Services`) | `120000.00` | Explicit `ProductMapping`: `COMPLY-DEMO-ERP-001` → `12406000000006149` |
| **Subtotal** | **`120000.00`** | Pre-VAT Deal amount verified against CRM Deal & Product |
| **VAT Rate** | **`5.00%`** | Historical pre-flight calculation prior to `DEMO_SIMULATED_VAT` (native `tax_id` blocked on unregistered org `170000552713`) |
| **VAT Amount (Historical Target) / Non-Tax Simulation** | **`6000.00`** | Computed (`roundCurrency(120000.00 * 5.00 / 100)`); in live `DEMO_SIMULATED_VAT` execution, statutory `taxAmount = 0.00` and `simulatedVatAmount = 6000.00` (not statutory VAT) |
| **Sales Order Total** | **`126000.00`** | Gross billing total (`120000.00` contract subtotal + `6000.00` historical VAT target / demo non-tax simulation) |

---

## 3. Pre-Flight Verification & Field Mechanism Results

| Check | Expected | Observed Result | Status |
| --- | --- | --- | --- |
| CRM Deal verification | `Closed Won`, `AED 120,000`, Go-live `2026-12-15` | `Stage=Closed Won`, `Amount=120000`, `Go_live_date=2026-12-15T09:00:00+04:00` | PASS |
| Mapped Customer in PostgreSQL | Active `MATCHED` customer | `Customer.zohoContactId=12406000000009002` (`MATCHED`) | PASS |
| Explicit `ProductMapping` | `COMPLY-DEMO-ERP-001` → `12406000000006149` | Persisted `id=cmx0aixsl0000ud2k1akqqivv`, `isActive=true` | PASS |
| Books Item verification | Active item `12406000000006149` | `status=active`, `rate=120000`, `name="ERP Implementation Services"` | PASS |
| CRM Deal ID target field check | Custom field or `reference_number` | `/settings/fields?entity=salesorder` has `customfields.salesorder=[]`; standard `reference_number` supported | PASS (`reference_number`) |
| UAE 5% VAT Tax configuration | Confirmed active 5% VAT tax ID | `is_tax_enabled=false`, `taxes=[]` (`availableTaxesCount=0`) | **BLOCKED** |
| CRM Deal custom fields left untouched | Read-only CRM calls only | `Integration_Status="pending"`, `Zoho_sales_order_id=null` | PASS |

---

## 4. Idempotency & Concurrency Outcome

- **Idempotency Outcome:** `outcome: "BLOCKED_TAX_CONFIG"`, `creationOutcome: "NOT_ATTEMPTED"`, `dryRun: true`.
- **Idempotency Key:** `books-salesorder:170000552713:8626000000268001`.
- **Database State:** Zero `SalesOrder` rows created (`dbSalesOrdersCount: 0`); explicit `ProductMapping` (`cmx0aixsl0000ud2k1akqqivv`) persisted for deterministic lookup; cross-process advisory lock (`pg_advisory_xact_lock`) + write-ahead `OutboxEvent` (`UNKNOWN`) reconciliation logic implemented and unit-tested.

---

## 5. Pre-Flight & Inspection API Calls (`ApiLog`)

- **Dry-Run Pre-Flight Correlation ID:** `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` (`6` read-only `GET` calls, `0` `POST` calls).
- **Initial Schema/Tax Inspection Correlation IDs:** `task012-inspect-326f3fd9-aa58-42d2-bd3f-de811525eba9`, `task012-tax-inspect-b4b34b56-3319-4e0b-8e36-b1d63633d050`.

| # | Correlation ID | Provider | Method | Endpoint | HTTP | Duration (ms) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `CRM` | `GET` | `/crm/v7/Deals/8626000000268001` | 200 | 898 | Success |
| 2 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `CRM` | `GET` | `/crm/v7/Deals/8626000000268001/Products?fields=id%2CProduct_Name%2CProduct_Code%2CUnit_Price%2CProduct_Active&per_page=50` | 200 | 223 | Success |
| 3 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `ZOHO_BOOKS` | `GET` | `/books/v3/items/12406000000006149?organization_id=170000552713` | 200 | 256 | Success |
| 4 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `ZOHO_BOOKS` | `GET` | `/books/v3/settings/fields?organization_id=170000552713&entity=salesorder` | 200 | 459 | Success |
| 5 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `ZOHO_BOOKS` | `GET` | `/books/v3/settings/taxes?organization_id=170000552713&filter_by=Taxes.All&per_page=200` | 200 | 117 | Success |
| 6 | `task012-dryrun-0d2df8b3-ca47-4ab9-b59e-c82c67931fd6` | `ZOHO_BOOKS` | `GET` | `/books/v3/settings/taxes/preferences?organization_id=170000552713` | 200 | 128 | Success |
