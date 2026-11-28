# Field Mapping & Data Ownership Reference

This document specifies every field mapped between **Zoho CRM (UAE)**, **PostgreSQL**, and **Zoho Books (UAE)**, along with explicit ownership boundaries.

## 1. Data Ownership Boundaries

- **CRM-Owned Fields (Read-Only for Integration):** Never modified by automated integration jobs, webhooks, or reconciliation (`Account_Name`, `Deal_Name`, `Stage`, `Amount`, `Closing_Date`, `Go_live_date`, `Contact_Name`, `Description`, `Billing_*`).
- **Books-Owned Financial Truth:** Official invoice numbers (`INV-*`), invoice status (`draft`, `sent`, `partially_paid`, `paid`, `overdue`, `void`), remaining `balance`, payment IDs, payment numbers, and invoice allocations. Reverse sync always fetches authoritative Books records rather than trusting webhook bodies.
- **Integration-Owned CRM Fields:** Written back cleanly via `crmClient.updateModuleRecord` after forward sync, payment recording, or reverse-sync reconciliation.

---

## 2. CRM Accounts & Contacts -> Zoho Books Contacts

| CRM Source Field | PostgreSQL (`Customer`) | Zoho Books Target (`contacts`) | Owning System | Sync Direction | Notes |
|---|---|---|---|---|---|
| `Accounts.id` | `crmCustomerId` (unique) | External correlation in DB | Zoho CRM | `CRM → DB` | Checked first in matching rule 1 |
| `Accounts.Account_Name` | `name`, `companyName` | `contact_name`, `company_name` | Zoho CRM | `CRM → DB → Books` | Normalized company matching (candidate only) |
| `Accounts.TRN` / `Tax_ID` | `taxId` | `gst_no` / tax ID field (when present) | Zoho CRM | `CRM → DB → Books` | Exact match rule 2 when available |
| `Contacts.First_Name`, `Last_Name` | Primary contact snapshot | `contact_persons[0].first_name`, `last_name` | Zoho CRM | `CRM → Books` | Attached on customer creation |
| `Contacts.Email`, `Phone` | `email`, `phone` | `contact_persons[0].email`, `phone` | Zoho CRM | `CRM → DB → Books` | Masked/redacted in logs & UI |
| Default Org Currency | `currency` (`AED`) | `currency_code` (`AED`) | Zoho Books Org | `DB → Books` | Enforced UAE org currency |
| — | `zohoContactId` (unique) | `contact.contact_id` | Zoho Books | `Books → DB` | Stored upon verified create/match |

---

## 3. CRM Deals & Products -> Zoho Books Items & Sales Orders

### Explicit Product Mapping (`ProductMapping`)

The integration **never infers or guesses** a Zoho Books Item. Unmapped or inactive items are rejected with `BLOCKED_UNMAPPED_ITEM`.

| CRM Product Field | PostgreSQL (`ProductMapping`) | Zoho Books Item |
|---|---|---|
| `Products.Product_Code` (and `Products.id`) | `crmProductId` (`COMPLY-DEMO-ERP-001`) | `zohoItemId` (`12406000000006149`) |
| `Products.Product_Name` | `crmProductName` | `zohoItemName` (`ERP Implementation Services`) |
| `Products.Product_Active` | `isActive` | Books `item.status === 'active'` |

### Sales Order Mapping

| CRM Deal Source | PostgreSQL (`SalesOrder`) | Zoho Books (`salesorders`) | Transformation / Rule |
|---|---|---|---|
| `Deals.id` | `Deal.crmDealId` | `reference_number` | Deterministic link back to CRM Deal |
| Mapped `Customer.zohoContactId` | `Deal.customerId` | `customer_id` | Pre-requisite customer sync |
| `Deals.Amount` | `subtotalAmount` (`120000.00`) | Primary `line_items[0].rate` × `1` | Linked to `ProductMapping.zohoItemId` |
| `DEMO_TAX_MODE = NATIVE_UAE_VAT` | `taxAmount` (5% VAT) | `line_items[0].tax_id` (verified active 5%) | Blocked if active 5% tax missing |
| `DEMO_TAX_MODE = DEMO_SIMULATED_VAT` | `simulatedVatAmount` (`6000.00`), `taxAmount = 0.00` | Additional service line item `Demo-only VAT simulation (not a tax)` (`product_type: "service"`, no `item_id`, no `tax_id`) | Explicitly disclosed in `notes` & `terms` |
| Gross Billing Total | `totalAmount` (`126000.00`) | `salesorder.total` | `subtotalAmount + taxAmount + simulatedVatAmount` via `Prisma.Decimal` (`120000.00` subtotal + `0.00` statutory VAT + `6000.00` demo non-tax simulation in unregistered demo org `170000552713`) |
| `Deals.Closing_Date` | `Deal.closedWonAt` | `date` (`YYYY-MM-DD`) | Read-only from CRM |

---

## 4. Deal Milestones -> Zoho Books Invoices

| Milestone Split | PostgreSQL (`Milestone` & `Invoice`) | Zoho Books (`invoices`) | Due / Schedule Rule |
|---|---|---|---|
| **Signing (50%)** | `sequenceOrder: 1`, `amount: 63000.00` | `reference_number: <crmDealId>-SIGNING`, `salesorder_id` | Eligible immediately on Sales Order sync |
| **Go-live (30%)** | `sequenceOrder: 2`, `amount: 37800.00` | `reference_number: <crmDealId>-GO_LIVE`, `salesorder_id` | Persisted in `OutboxEvent` with `nextRetryAt = Go_live_date` (`2026-12-15`) |
| **Final (20%)** | `sequenceOrder: 3`, `amount: 25200.00` | `reference_number: <crmDealId>-FINAL`, `salesorder_id` | Persisted in `OutboxEvent` with `nextRetryAt = Go_live_date + 90` calendar days (`2027-03-15`) |

- Invoice creation splits `subtotalAmount`, `taxAmount` (or `simulatedVatAmount`), and `amount` using `calculateMilestoneSchedule` with remainder reconciliation on the final milestone.
- Books Sales Order in `draft` state is marked `open` (`POST /salesorders/{id}/status/open`) before invoicing.

---

## 5. Zoho Books Payments -> CRM Integration-Owned Deal Fields

| Metric / Field | CRM Deal API Name (`Deals`) | Owner | Sync Direction | Computation Rule (`Prisma.Decimal`) |
|---|---|---|---|---|
| Sync Status | `Integration_Status` | Integration | `Books / DB → CRM` | `"synced"` (exact lowercase picklist value verified via metadata) |
| Sales Order ID | `Zoho_sales_order_id` | Integration | `Books → DB → CRM` | `SalesOrder.zohoSalesOrderId` (`12406000000006171`) |
| Sales Order Total | `Sales_Order_Total` | Integration | `Books → DB → CRM` | Gross SO total (`126000`: includes `6000` `simulatedVatAmount` non-tax charge in `DEMO_SIMULATED_VAT`, `0.00` statutory VAT) |
| Total Invoiced | `total_invoiced` | Integration | `Books → DB → CRM` | Sum of active non-`VOID`, non-`DELETED` invoices |
| Total Collected | `Total_Collected` | Integration | `Books → DB → CRM` | Sum of non-`VOID` `PaymentAllocation.allocatedAmount` linked to this Deal |
| Unpaid Invoiced | `Unpaid_Invoiced_Amount` | Integration | `Books → DB → CRM` | `sum(invoice.amount - allocated)` across active invoices |
| Uninvoiced Amount | `Uninvoiced_Amount` | Integration | `Books → DB → CRM` | `max(0, Sales_Order_Total - total_invoiced)` |
| Overdue Amount | `Overdue_Amount` | Integration | `Books → DB → CRM` | Unpaid balance of active invoices where `dueDate < todayUTC` |
| Invoiced % | `Invoiced_Percentage` | Integration | `Books → DB → CRM` | `round(total_invoiced / Sales_Order_Total * 100, 2)` |
| Collected % | `Collected_Percentage` | Integration | `Books → DB → CRM` | `round(Total_Collected / Sales_Order_Total * 100, 2)` |
| Next Due Date | `next_due_date` | Integration | `Books → DB → CRM` | Earliest unpaid invoice `dueDate`, else earliest `NOT_INVOICED` milestone `dueDate` |
| Last Sync Time | `last_synced_at` | Integration | `Books → DB → CRM` | UTC ISO-8601 without milliseconds (`YYYY-MM-DDTHH:mm:ssZ`) |
