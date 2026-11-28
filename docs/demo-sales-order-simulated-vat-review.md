# Sales Order Tax Modes & Simulated VAT Review (`TASK 012.2`)

- **Dry-Run Correlation ID:** `fe9e7d4d-6fe1-43ef-bec8-190534d1c847`
- **Target CRM Deal:** `8626000000268001` (`Complyance ERP Implementation — Demo`, `Closed Won`, Closing `2026-11-28`, Go-live `2026-12-15`)
- **Mapped Zoho Books Customer:** `12406000000009002` (`Complyance Demo Technologies`)
- **Mapped Zoho Books Item:** `12406000000006149` (`ERP Implementation Services`, `status=active`, `rate=120000`)
- **Zoho Books Organization:** `170000552713` (`is_tax_enabled=false`, `tax_reg_no=""`, `taxes=[]`)
- **Execution Guard:** **DRY-RUN ONLY** — zero Sales Orders created, zero Books items created, zero CRM modifications.

---

## 1. Explicit Tax Modes & Safe Default

- **`NATIVE_UAE_VAT` (safe default when `DEMO_TAX_MODE` is unset or `NATIVE`):**
  - Verifies active `5%` UAE VAT via `/books/v3/settings/taxes` and `/books/v3/settings/taxes/preferences`.
  - Uses the confirmed Zoho `tax_id`. Never fabricates a `tax_id` or TRN.
  - Stops with `BLOCKED_TAX_CONFIG` when Zoho Books VAT is disabled or missing (never falls back to simulated mode).
- **`DEMO_SIMULATED_VAT` (enabled explicitly via `DEMO_TAX_MODE=SIMULATED` or `--tax-mode=simulated`):**
  - Represents the `5%` demo billing charge (`AED 6,000.00`) as an explicitly disclosed **non-tax line item**, leaving `tax_id`, `tax_percentage`, and TRN fields completely unset.
  - **No silent mode switching:** `salesOrderSyncService` refuses to mix `NATIVE_UAE_VAT` and `DEMO_SIMULATED_VAT` on the same Deal/Sales Order (`BLOCKED_TAX_MODE_MISMATCH`).

---

## 2. How the Simulated Charge Is Represented & Accounted For

1. **Line 1 (Actual Contract Revenue — Preserved Separately):**
   - References mapped Books Item `12406000000006149` (`ERP Implementation Services`, mapped under `Sales` account `12406000000000394`) for `AED 120,000.00` with **no `tax_id`**.
2. **Line 2 (Demo-Only Simulation Line — Explicitly Non-Tax):**
   - Zoho Books Sales Orders v3 supports inline non-item lines (`name`, `description`, `rate`, `quantity` without `item_id` or `tax_id`) as well as catalog-backed service items.
   - Represented on the Sales Order as `"Demo-only VAT simulation (not a tax)"` (`rate: 6000`, `quantity: 1`, **no `tax_id`**).
   - If later backed by an explicit Zoho Books Item for Invoice generation, the recommended item uses **non-tax account `Other Charges` (`12406000000000475`, `account_type=income`)** — explicitly avoiding `Output VAT` (`12406000000006043`), `VAT Payable` (`12406000000000382`), and primary `Sales` (`12406000000000394`) so simulated demo charges never appear in statutory tax ledgers or operating service revenue.
3. **Header Disclaimers (`notes` & `terms`):**
   - Both `notes` and `terms` disclose that organization `170000552713` has VAT disabled and no TRN, that Line 2 is a non-tax demo simulation, and that the Sales Order/subsequent invoices do not constitute a UAE Tax Invoice.
4. **PostgreSQL & UI Separation:**
   - Added `TaxMode` enum (`NATIVE_UAE_VAT`, `DEMO_SIMULATED_VAT`) and `simulatedVatAmount` column to `Deal`, `DealProduct`, `SalesOrder`, `Milestone`, and `Invoice` (`migration: 20261128111147_add_demo_tax_mode`).
   - Under `DEMO_SIMULATED_VAT`: `vatRate = 0.00`, `vatAmount = 0.00` (actual statutory tax), `simulatedVatAmount = 6000.00`, `dealValue = 120000.00`, `totalAmount = 126000.00`.
   - `GET /api/finance/summary` and the React UI (`frontend/src/App.tsx`) display **Contract Revenue**, **Actual Statutory VAT**, and **Simulated Charge (Not Tax)** as separate rows with a visible non-tax disclosure banner.

---

## 3. Financial & 50/30/20 Milestone Allocation Summary (`Prisma.Decimal`)

> **Disclaimer:** *Demo billing allocations only (50% Signing / 30% Go-live / 20% 90 days after go-live across the gross demo total). Not a statement about statutory UAE VAT treatment.*

| Segment | % | Contract Subtotal (`AED`) | Actual Statutory VAT (`AED`) | Simulated Charge (`AED`, Not Tax) | Gross Billing Allocation (`AED`) | Due Date |
| --- | --- | --- | --- | --- | --- | --- |
| Contract Totals | `100.00%` | `120000.00` | `0.00` | `6000.00` | `126000.00` | — |
| 1. Signing (`SIGNING`) | `50.00%` | `60000.00` | `0.00` | `3000.00` | **`63000.00`** | On signing (`null`) |
| 2. Go-live (`GO_LIVE`) | `30.00%` | `36000.00` | `0.00` | `1800.00` | **`37800.00`** | `2026-12-15` (+0d) |
| 3. Final (`FINAL`) | `20.00%` | `24000.00` | `0.00` | `1200.00` | **`25200.00`** | `2027-03-15` (+90d) |
| **Reconciled Sum** | **`100.00%`** | **`120000.00`** | **`0.00`** | **`6000.00`** | **`126000.00`** | Exact match |

---

## 4. Exact Proposed Zoho Books API Payloads (For Review Only)

### 4.1 Proposed Sales Order Payload (`POST /books/v3/salesorders?organization_id=170000552713`)

```json
{
  "customer_id": "12406000000009002",
  "reference_number": "8626000000268001",
  "date": "2026-11-28",
  "shipment_date": "2026-12-15",
  "notes": "DEMO-ONLY BILLING SIMULATION (NOT STATUTORY VAT): Zoho Books organization 170000552713 has UAE VAT disabled and no TRN. The separate line \"Demo-only VAT simulation (not a tax)\" (AED 6,000.00) models a 5% gross demo billing total of AED 126,000.00 while preserving contract service revenue separately at AED 120,000.00. No VAT tax_id or TRN is claimed; this is not a UAE Tax Invoice.",
  "terms": "Demo billing simulation only (50% Signing AED 63,000 / 30% Go-live AED 37,800 / 20% 90d post go-live AED 25,200). Not a statement of statutory UAE VAT registration or tax assessment.",
  "line_items": [
    {
      "item_id": "12406000000006149",
      "name": "ERP Implementation Services",
      "description": "Contract implementation scope from CRM Deal 8626000000268001 (Complyance ERP Implementation — Demo)",
      "rate": 120000,
      "quantity": 1
    },
    {
      "name": "Demo-only VAT simulation (not a tax)",
      "description": "Demo-only 5% billing simulation (AED 6,000.00). Not actual VAT; no Zoho tax_id or TRN applied.",
      "rate": 6000,
      "quantity": 1
    }
  ]
}
```

### 4.2 Optional Explicit Books Item Payload (Only If Catalog Item Creation Is Approved)

If you prefer Line 2 to reference a catalog `item_id` rather than an inline line item (for example when converting the Sales Order to Invoices):

```json
{
  "name": "Demo-only VAT simulation (not a tax)",
  "rate": 6000,
  "product_type": "service",
  "item_type": "sales",
  "account_id": "12406000000000475",
  "description": "Non-tax 5% demo billing simulation (AED 6,000.00 on AED 120,000.00 contract). Not statutory UAE VAT and not linked to Output VAT / VAT Payable."
}
```

*(Account `12406000000000475` = `Other Charges`, type `income`.)*
