# Demo CRM Records Verification Report

- **Verified At:** 2026-11-28T14:01:07.548Z
- **Correlation ID:** `a5aa8b6e-62c7-4a3d-9f11-ed497fda1ee7`
- **Overall Verification Status:** **FAIL (See Discrepancies)**
- **Mode:** Read-only `GET` verification (`ApiLog` recorded, credentials & personal PII redacted)

---

## 1. Verification Checks Summary

| Check | Status | Expected | Actual |
| --- | --- | --- | --- |
| Demo Account retrieved | **PASS** | 8626000000266001 (Complyance Demo Technologies) | 8626000000266001 (Complyance Demo Technologies) |
| Demo Contact retrieved and linked to Account | **PASS** | 8626000000267001 linked to Account 8626000000266001 | 8626000000267001 (Alex Morgan), Account_Name.id=8626000000266001 |
| Deal name and closing date | **PASS** | Deal_Name="Complyance ERP Implementation — Demo", Closing_Date="2026-11-28" | Deal_Name="Complyance ERP Implementation — Demo", Closing_Date="2026-11-28" |
| Deal stage is Closed Won | **PASS** | Closed Won | Closed Won |
| Deal amount is AED 120,000 | **PASS** | 120000 (AED) | 120000 (Currency=unset, $currency_symbol=AED) |
| Deal linked Account and Contact IDs | **PASS** | Account=8626000000266001, Contact=8626000000267001 | Account=8626000000266001, Contact=8626000000267001 |
| Go-live date set and integration-owned fields not prematurely Synced | **FAIL** | Go_live_date present (2026-12-15...), Integration_Status != Synced, Books IDs null | Go_live_date="2026-12-15T09:00:00+04:00", Integration_Status="synced", Zoho_sales_order_id="12406000000006171" |
| Demo Product name, code, unit price, and active status | **PASS** | ERP Implementation Services / COMPLY-DEMO-ERP-001 / 120000 / Active=true | ERP Implementation Services / COMPLY-DEMO-ERP-001 / 120000 / Active=true |
| Deal–Product association via Deals related Products API | **PASS** | Related product 8626000000264006 present on GET /crm/v7/Deals/8626000000268001/Products | 8626000000264006 (ERP Implementation Services) |

---

## 2. Retrieved Record Details

### Deal (`8626000000268001`)

- **Deal Name:** Complyance ERP Implementation — Demo
- **Stage:** `Closed Won`
- **Amount:** `120000` (Currency: `unset`, Symbol: `AED`)
- **Closing Date:** `2026-11-28`
- **Go-live Date:** `2026-12-15T09:00:00+04:00`
- **Linked Account:** Complyance Demo Technologies (`8626000000266001`)
- **Linked Contact:** Alex Morgan (`8626000000267001`)

**Integration-Owned Custom Fields:**

| API Name | Value |
| --- | --- |
| `Go_live_date` | 2026-12-15T09:00:00+04:00 |
| `Integration_Status` | synced |
| `Zoho_sales_order_id` | 12406000000006171 |
| `next_due_date` | 2026-11-28 |
| `last_synced_at` | 2026-11-28T17:01:22+04:00 |
| `total_invoiced` | 63000 |
| `Sales_Order_Total` | 126000 |
| `Unpaid_Invoiced_Amount` | 43000 |
| `Total_Collected` | 20000 |
| `Overdue_Amount` | 0 |
| `Uninvoiced_Amount` | 63000 |
| `Collected_Percentage` | 15.87 |
| `Invoiced_Percentage` | 50 |

### Linked Account (`8626000000266001`)

- **Account Name:** Complyance Demo Technologies | **Billing City/Country:** Dubai / United Arab Emirates

### Linked Contact (`8626000000267001`)

- **Contact Name:** Alex Morgan | **Linked Account ID:** `8626000000266001` | **Email present:** true | **Phone present:** true

### Product (`8626000000264006`) & Deal–Product Association

- **Product Name:** ERP Implementation Services | **Product Code:** `COMPLY-DEMO-ERP-001` | **Unit Price:** `120000` | **Active:** `true`
- **Related Products Returned by `GET /crm/v7/Deals/8626000000268001/Products`:** 1
  - `8626000000264006` — ERP Implementation Services (Code: `COMPLY-DEMO-ERP-001`, Unit Price: `120000`, Active: `true`)

---

## 3. Discrepancies & Notes

- Deal Integration_Status is "synced" before Books sync.
