# First Closed Won Deal Assessment

> **Historical Snapshot Notice:** This document captures the initial CRM assessment (`2026-11-28T09:51:33.982Z`) of the sample CRM deal `Morlong Associates` (`8626000000262193`), prior to seeding demo deal `8626000000268001` and adopting `DEMO_SIMULATED_VAT` for the unregistered Zoho Books demo organization `170000552713` (no VAT registration/TRN).

- **Generated At:** 2026-11-28T09:51:33.982Z
- **Correlation ID:** `5704ad03-71c5-42ab-84bb-c258081c98cd`
- **Zoho Books Organization ID:** `170000552713`
- **Closed Won Deals Found:** 1
- **Existing Zoho Books Contacts:** 0

---

## 1. Closed Won Deals Inspected

| Deal ID | Deal Name | Amount | Currency | Closing Date | Go-live Date | Account | Contact | Products | Score |
| --- | --- | ---: | --- | --- | --- | --- | --- | ---: | ---: |
| `8626000000262193` | Morlong Associates | 35000 | unset (default AED) | 2026-12-01 | — | Morlong Associates (Sample) | Mitsue Tollner (Sample) | 0 | 60/100 |

### Deal Details: Morlong Associates (`8626000000262193`)

- **Can Create Books Customer:** Yes
- **Account:** Morlong Associates (Sample) (`8626000000262051`) (Billing address present: true, Phone present: true)
- **Contact:** Mitsue Tollner (Sample) (`8626000000262152`) (Email present: true, Phone present: true)
- **Associated Products:** None

**Custom Integration Fields Snapshot:**

| API Name | Value |
| --- | --- |
| `Go_live_date` | — |
| `Integration_Status` | — |
| `Zoho_sales_order_id` | — |
| `next_due_date` | — |
| `last_synced_at` | — |
| `total_invoiced` | — |
| `Sales_Order_Total` | — |
| `Unpaid_Invoiced_Amount` | — |
| `Total_Collected` | — |
| `Overdue_Amount` | — |
| `Uninvoiced_Amount` | — |
| `Collected_Percentage` | — |
| `Invoiced_Percentage` | — |

---

## 2. Selected Deal & Reason for Selection

- **Best Existing Closed Won Candidate:** **Morlong Associates** (`8626000000262193`, Qualification Score: `60/100`)
- **Selection Reason:** It is the highest-scoring (and currently only) `Closed Won` deal in CRM, with both an Account (`8626000000262051`) and a Contact with email (`8626000000262152`) linked, making Zoho Books customer creation possible.
- **Final Integration Strategy Recommendation:** **Create a dedicated fictional demo deal**

- Best existing Closed Won candidate is "Morlong Associates" (`8626000000262193`) with score 60/100.
- Its amount is `35000`, whereas the target demonstration scenario and Books item `ERP Implementation Services` (`12406000000006149`) are priced at `AED 120,000` pre-VAT (`AED 126,000` incl. 5% VAT).
- Its `Go_live_date` is currently `null`, which prevents calculating the Final 20% milestone (`goLiveDate + 90` calendar days) without populating it first.
- It has `0` associated CRM Products, and the CRM account currently contains sample US-style seed records (`(Sample)`).
- Creating a dedicated fictional demo deal (e.g., AED 120,000 pre-VAT, linked UAE demo Account + Contact with TRN/email, populated `Go_live_date`, and a linked CRM Product mapped explicitly to Books item `12406000000006149`) keeps sample CRM records intact and exercises every milestone, VAT, and `ProductMapping` requirement cleanly.

---

## 3. Missing Information & Data Inconsistencies

- Deal `Currency` field is not populated on CRM record (integration must default to `AED`).
- `Go_live_date` is null on the Deal (required to compute Go-live and Final +90d milestone due dates).
- 0 CRM Products associated with the Deal (no line items for `DealProduct` / `ProductMapping`).

---

## 4. Product Mapping Recommendation (`ERP Implementation Services`)

- **Books Item:** **ERP Implementation Services** (`12406000000006149`)
- **Item Type / Product Type:** `sales_and_purchases` / `service`
- **Sales Rate:** `120000`
- **Status:** `active`
- **Suitable for Explicit Mapping:** **Yes**

- Item status is `active`.
- Item type is `sales_and_purchases` (service), eligible for Sales Orders & Invoices.
- Base sales rate is `120000`, matching the AED 120,000 pre-VAT scenario.
- No default tax rule (`tax_id`) is attached on the Books item; UAE 5% VAT must be applied explicitly during Sales Order / Invoice mapping or configured on the item.
- Existing CRM Closed Won deal(s) have 0 linked CRM Products, so mapping requires either linking a CRM Product via `ProductMapping` or using a controlled fallback item mapping.

- **Recommendation:** Create a corresponding CRM Product (e.g., `ERP Implementation Services`, unit price `120000`) and store an explicit 1:1 `ProductMapping` row linking `crmProductId` → `zohoItemId = "12406000000006149"` before syncing Sales Orders.

---

## 5. Required CRM-to-Books Field Mapping

| Integration Target | Zoho CRM Source API Name | Zoho Books Target Field | Transformation / Rule |
| --- | --- | --- | --- |
| `Customer.crmCustomerId` | `Accounts.id` (`Deals.Account_Name.id`) | `contact.zcrm_account_id` / internal DB | Unique CRM Account ID |
| `Customer.name` | `Accounts.Account_Name` | `contact.contact_name`, `contact.company_name` | Strip `(Sample)` only if testing; match via name/TRN |
| Primary Contact | `Contacts.First_Name`, `Last_Name`, `Email` | `contact.contact_persons[0]` | Attach primary contact person on customer create |
| `Deal.crmDealId` | `Deals.id` | `salesorder.reference_number` | Idempotent external deal reference |
| `Deal.dealValue` | `Deals.Amount` | Line item rate / subtotal | Pre-VAT (`120000.00` for demo deal) |
| 5% Charge (`NATIVE_UAE_VAT` vs `DEMO_SIMULATED_VAT`) | Configured UAE 5% VAT (`NATIVE_UAE_VAT`) or demo simulation | `salesorder.line_items[].tax_id` (only in `NATIVE_UAE_VAT`) or non-tax simulation line item (`DEMO_SIMULATED_VAT`) | Compute via `financialCalculator` (`6000.00` statutory VAT when `NATIVE_UAE_VAT`; in unregistered demo org `170000552713` under `DEMO_SIMULATED_VAT`, statutory `taxAmount = 0.00`, `simulatedVatAmount = 6000.00`, gross `126000.00`, no `tax_id` sent) |
| `Deal.currency` | `Deals.Currency` (fallback `AED`) | `currency_code` | Default `AED` when unset in CRM |
| `Deal.goLiveDate` | `Deals.Go_live_date` | Milestone schedule basis | Final 20% due date = `Go_live_date + 90` calendar days |
| `ProductMapping` | `Deals` related `Products.id` | `salesorder.line_items[].item_id` (`12406000000006149`) | Explicit mapping in `ProductMapping` table |
| CRM Write-Back | — | `Deals.Integration_Status`, `Zoho_sales_order_id`, `Sales_Order_Total`, `total_invoiced`, `Uninvoiced_Amount`, `Unpaid_Invoiced_Amount`, `Total_Collected`, `Overdue_Amount`, `Invoiced_Percentage`, `Collected_Percentage`, `next_due_date`, `last_synced_at` | Updated after Books Sales Order / Invoice / Payment sync |
