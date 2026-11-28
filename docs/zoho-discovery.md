# Zoho CRM & Zoho Books Data Discovery Report

- **Generated At:** 2026-11-28T09:46:52.479Z
- **Correlation ID:** `df2a38dd-db80-427a-b4da-0500e2035939`
- **Zoho Books Organization ID:** `170000552713`
- **Scope & Security:** Read-only metadata & sample discovery; tokens, secrets, and personal contact PII (emails, phones, addresses) are excluded.

---

## 1. Custom Fields Identified (Exact Zoho API Names)

#### Deals Custom Fields (13)

| Display Label | API Name | Data Type | Required | Read-Only |
| --- | --- | --- | --- | --- |
| Go-live date | `Go_live_date` | `datetime` | false | false |
| Integration Status | `Integration_Status` | `picklist` | false | false |
| Zoho sales order id | `Zoho_sales_order_id` | `text` | false | false |
| next due date | `next_due_date` | `date` | false | false |
| last synced at | `last_synced_at` | `datetime` | false | false |
| total invoiced | `total_invoiced` | `currency` | false | false |
| Sales Order Total | `Sales_Order_Total` | `currency` | false | false |
| Unpaid Invoiced Amount | `Unpaid_Invoiced_Amount` | `currency` | false | false |
| Total Collected | `Total_Collected` | `currency` | false | false |
| Overdue Amount | `Overdue_Amount` | `currency` | false | false |
| Uninvoiced Amount | `Uninvoiced_Amount` | `currency` | false | false |
| Collected Percentage | `Collected_Percentage` | `percent` | false | false |
| Invoiced Percentage | `Invoiced_Percentage` | `percent` | false | false |

- **Accounts:** No custom fields found (`custom_field === true`).

- **Contacts:** No custom fields found (`custom_field === true`).

- **Products:** No custom fields found (`custom_field === true`).

---

## 2. Deal Stages & Existing Deal Counts

- **Total Deals Scanned:** 10

### Actual Deal Counts by Stage

| Stage | Count |
| --- | ---: |
| Id. Decision Makers | 2 |
| Needs Analysis | 2 |
| Closed Lost | 1 |
| Closed Won | 1 |
| Negotiation/Review | 1 |
| Proposal/Price Quote | 1 |
| Value Proposition | 1 |
| Qualification | 1 |

### Configured `Stage` Picklist Values (from CRM Metadata)

| Display Value | Actual Value |
| --- | --- |
| Qualification | `Qualification` |
| Needs Analysis | `Needs Analysis` |
| Value Proposition | `Value Proposition` |
| Identify Decision Makers | `Id. Decision Makers` |
| Proposal/Price Quote | `Proposal/Price Quote` |
| Negotiation/Review | `Negotiation/Review` |
| Closed Won | `Closed Won` |
| Closed Lost | `Closed Lost` |
| Closed Lost to Competition | `Closed Lost to Competition` |

---

## 3. Sample CRM Deals (10 fetched)

| Deal ID | `Deal_Name` | `Stage` | `Amount` | `Closing_Date` | `Account_Name` | `Contact_Name` | `Owner` | `Modified_Time` | `Created_Time` | `Type` | `Record_Status__s` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `8626000000262196` | King | Id. Decision Makers | 60000 | 2026-12-01 | {"id":"8626000000262054","name":"King (Sample)"} | {"id":"8626000000262155","name":"Kris Marrier (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | New Business | Available |
| `8626000000262195` | Truhlar And Truhlar Attys | Needs Analysis | 45000 | 2026-11-29 | {"id":"8626000000262053","name":"Truhlar And Truhlar (Sample)"} | {"id":"8626000000262154","name":"Sage Wieser (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | New Business | Available |
| `8626000000262194` | Commercial Press | Closed Lost | 45000 | 2026-11-30 | {"id":"8626000000262052","name":"Commercial Press (Sample)"} | {"id":"8626000000262153","name":"Leota Dilliard (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |
| `8626000000262193` | Morlong Associates | Closed Won | 35000 | 2026-12-01 | {"id":"8626000000262051","name":"Morlong Associates (Sample)"} | {"id":"8626000000262152","name":"Mitsue Tollner (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |
| `8626000000262192` | Chapman | Negotiation/Review | 70000 | 2026-11-29 | {"id":"8626000000262050","name":"Chapman (Sample)"} | {"id":"8626000000262151","name":"Simon Morasca (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |
| `8626000000262191` | Printing Dimensions | Proposal/Price Quote | 25000 | 2026-12-04 | {"id":"8626000000262049","name":"Printing Dimensions (Sample)"} | {"id":"8626000000262150","name":"Donette Foller (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |
| `8626000000262190` | Feltz Printing Service | Id. Decision Makers | 45000 | 2026-12-02 | {"id":"8626000000262048","name":"Feltz Printing Service (Sample)"} | {"id":"8626000000262149","name":"Capla Paprocki (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | New Business | Available |
| `8626000000262189` | Chemel | Value Proposition | 70000 | 2026-11-29 | {"id":"8626000000262047","name":"Chemel (Sample)"} | {"id":"8626000000262148","name":"James Venere (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |
| `8626000000262188` | Chanay | Needs Analysis | 55000 | 2026-11-30 | {"id":"8626000000262046","name":"Chanay (Sample)"} | {"id":"8626000000262147","name":"Josephine Darakjy (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | New Business | Available |
| `8626000000262187` | Benton | Qualification | 250000 | 2026-11-29 | {"id":"8626000000262045","name":"Benton (Sample)"} | {"id":"8626000000262146","name":"John Butt (Sample)"} | {"id":"8626000000192001","name":"dextralancers"} | 2026-11-28T11:59:44+04:00 | 2026-11-28T11:59:44+04:00 | Existing Business | Available |

---

## 4. CRM Accounts, Contacts & Products (Names & IDs)

### CRM Accounts (10)

| Account ID | Account Name | Currency |
| --- | --- | --- |
| `8626000000262054` | King (Sample) | — |
| `8626000000262053` | Truhlar And Truhlar (Sample) | — |
| `8626000000262052` | Commercial Press (Sample) | — |
| `8626000000262051` | Morlong Associates (Sample) | — |
| `8626000000262050` | Chapman (Sample) | — |
| `8626000000262049` | Printing Dimensions (Sample) | — |
| `8626000000262048` | Feltz Printing Service (Sample) | — |
| `8626000000262047` | Chemel (Sample) | — |
| `8626000000262046` | Chanay (Sample) | — |
| `8626000000262045` | Benton (Sample) | — |

### CRM Contacts (10)

| Contact ID | Contact Name | Associated Account |
| --- | --- | --- |
| `8626000000262155` | Kris Marrier (Sample) | {"id":"8626000000262054","name":"King (Sample)"} |
| `8626000000262154` | Sage Wieser (Sample) | {"id":"8626000000262053","name":"Truhlar And Truhlar (Sample)"} |
| `8626000000262153` | Leota Dilliard (Sample) | {"id":"8626000000262052","name":"Commercial Press (Sample)"} |
| `8626000000262152` | Mitsue Tollner (Sample) | {"id":"8626000000262051","name":"Morlong Associates (Sample)"} |
| `8626000000262151` | Simon Morasca (Sample) | {"id":"8626000000262050","name":"Chapman (Sample)"} |
| `8626000000262150` | Donette Foller (Sample) | {"id":"8626000000262049","name":"Printing Dimensions (Sample)"} |
| `8626000000262149` | Capla Paprocki (Sample) | {"id":"8626000000262048","name":"Feltz Printing Service (Sample)"} |
| `8626000000262148` | James Venere (Sample) | {"id":"8626000000262047","name":"Chemel (Sample)"} |
| `8626000000262147` | Josephine Darakjy (Sample) | {"id":"8626000000262046","name":"Chanay (Sample)"} |
| `8626000000262146` | John Butt (Sample) | {"id":"8626000000262045","name":"Benton (Sample)"} |

### CRM Products (0)

No CRM Products found.

---

## 5. Zoho Books Contacts & Items

### Books Contacts (0)

No Zoho Books Contacts found.

### Books Items (1)

| Item ID | Name | SKU | Item Type | Product Type | Rate | Tax | Status |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| `12406000000006149` | ERP Implementation Services | — | sales_and_purchases | service | 120000 | — | active |

---

## 6. Matching Candidates & Gap Analysis

### Customer Matching Candidates (0)

No automatic name matches found between sampled CRM Accounts/Contacts and Books Contacts.

### CRM Product → Books Item Mapping Candidates (0)

No automatic matches found between sampled CRM Products and Books Items.

### Missing or Incompatible Fields

- **Deals — Go-Live Date:** Found `Go_live_date` ("Go-live date", `datetime`).
- **Accounts — Tax / TRN ID:** No TRN/VAT/Tax ID custom field found in CRM Accounts metadata; customer matching will rely on Account Name / Contact Name unless a TRN field is added.
- **Deals — Custom Integration Fields:** Found `Integration_Status` ("Integration Status", `picklist`), `Zoho_sales_order_id` ("Zoho sales order id", `text`), `last_synced_at` ("last synced at", `datetime`), `total_invoiced` ("total invoiced", `currency`), `Sales_Order_Total` ("Sales Order Total", `currency`), `Unpaid_Invoiced_Amount` ("Unpaid Invoiced Amount", `currency`), `Uninvoiced_Amount` ("Uninvoiced Amount", `currency`), `Invoiced_Percentage` ("Invoiced Percentage", `percent`).
- **Products — Tax / Catalog Fields:** Found `Tax` ("Tax", `multiselectpicklist`).
- **Zoho Books Contacts:** No contacts found in Books organization; customer sync will create new Books contacts or wait for existing contacts to be seeded.

---

## 7. Recommended Field Mapping for Integration

| Complyance Model Field | Source (Zoho CRM API Name) | Target (Zoho Books Field) | Notes |
| --- | --- | --- | --- |
| `Customer.crmCustomerId` | `Accounts.id` (from `Deals.Account_Name.id`) | `contact_id` (via matching/creation) | Use `CustomerMatchCandidate` when ambiguous |
| `Customer.name` | `Accounts.Account_Name` | `contact_name` / `company_name` | Normalized name match against Books Contacts |
| `Deal.crmDealId` | `Deals.id` | `SalesOrder.reference_number` | Unique CRM deal key |
| `Deal.title` | `Deals.Deal_Name` | `SalesOrder.notes` / line description | Human-readable deal title |
| `Deal.stage` | `Deals.Stage` | Triggers workflow on Closed Won / Go-Live | Driven by CRM metadata picklist values |
| `Deal.dealValue` | `Deals.Amount` | Pre-VAT subtotal (`Decimal(18,2)`) | VAT calculated via `financialCalculator` |
| `Deal.currency` | `Deals.Currency` (fallback `AED`) | `currency_code` | Default `AED` |
| `Deal.goLiveDate` | `Deals.Go_live_date` | Final milestone due date basis | `goLiveDate + 90` calendar days |
| `ProductMapping` | `Products.id` (`DealProduct.crmProductId`) | `Items.item_id` | Explicit mapping required before Sales Order sync |

**Detected CRM Deals Custom Fields:** `Go_live_date` (Go-live date), `Integration_Status` (Integration Status), `Zoho_sales_order_id` (Zoho sales order id), `next_due_date` (next due date), `last_synced_at` (last synced at), `total_invoiced` (total invoiced), `Sales_Order_Total` (Sales Order Total), `Unpaid_Invoiced_Amount` (Unpaid Invoiced Amount), `Total_Collected` (Total Collected), `Overdue_Amount` (Overdue Amount), `Uninvoiced_Amount` (Uninvoiced Amount), `Collected_Percentage` (Collected Percentage), `Invoiced_Percentage` (Invoiced Percentage)

---

## 8. Available Module Fields Reference (from Zoho CRM Metadata)

<details>
<summary>Deals — All 42 Metadata Fields (Click to expand)</summary>

| Display Label | API Name | Data Type | Custom | Required |
| --- | --- | --- | --- | --- |
| Deal Owner | `Owner` | `ownerlookup` | false | false |
| Amount | `Amount` | `currency` | false | false |
| Deal Name | `Deal_Name` | `text` | false | true |
| Closing Date | `Closing_Date` | `date` | false | false |
| Account Name | `Account_Name` | `lookup` | false | false |
| Stage | `Stage` | `picklist` | false | true |
| Type | `Type` | `picklist` | false | false |
| Probability (%) | `Probability` | `integer` | false | false |
| Expected Revenue | `Expected_Revenue` | `currency` | false | false |
| Next Step | `Next_Step` | `text` | false | false |
| Lead Source | `Lead_Source` | `picklist` | false | false |
| Campaign Source | `Campaign_Source` | `lookup` | false | false |
| Contact Name | `Contact_Name` | `lookup` | false | false |
| Created By | `Created_By` | `ownerlookup` | false | false |
| Modified By | `Modified_By` | `ownerlookup` | false | false |
| Created Time | `Created_Time` | `datetime` | false | false |
| Modified Time | `Modified_Time` | `datetime` | false | false |
| Last Activity Time | `Last_Activity_Time` | `datetime` | false | false |
| Lead Conversion Time | `Lead_Conversion_Time` | `integer` | false | false |
| Sales Cycle Duration | `Sales_Cycle_Duration` | `integer` | false | false |
| Overall Sales Duration | `Overall_Sales_Duration` | `integer` | false | false |
| Tag | `Tag` | `text` | false | false |
| Reason For Loss | `Reason_For_Loss__s` | `picklist` | false | false |
| Record Status | `Record_Status__s` | `picklist` | false | false |
| Change Log Time | `Change_Log_Time__s` | `datetime` | false | false |
| Record Id | `id` | `bigint` | false | false |
| Locked | `Locked__s` | `boolean` | false | false |
| Description | `Description` | `textarea` | false | false |
| Stage Modified Time | `Stage_Modified_Time` | `datetime` | false | false |
| Go-live date | `Go_live_date` | `datetime` | true | false |
| Integration Status | `Integration_Status` | `picklist` | true | false |
| Zoho sales order id | `Zoho_sales_order_id` | `text` | true | false |
| next due date | `next_due_date` | `date` | true | false |
| last synced at | `last_synced_at` | `datetime` | true | false |
| total invoiced | `total_invoiced` | `currency` | true | false |
| Sales Order Total | `Sales_Order_Total` | `currency` | true | false |
| Unpaid Invoiced Amount | `Unpaid_Invoiced_Amount` | `currency` | true | false |
| Total Collected | `Total_Collected` | `currency` | true | false |
| Overdue Amount | `Overdue_Amount` | `currency` | true | false |
| Uninvoiced Amount | `Uninvoiced_Amount` | `currency` | true | false |
| Collected Percentage | `Collected_Percentage` | `percent` | true | false |
| Invoiced Percentage | `Invoiced_Percentage` | `percent` | true | false |

</details>

<details>
<summary>Accounts — All 48 Metadata Fields (Click to expand)</summary>

| Display Label | API Name | Data Type | Custom | Required |
| --- | --- | --- | --- | --- |
| Billing Address - Latitude | `Billing_Latitude` | `double` | false | false |
| Billing Address - Longitude | `Billing_Longitude` | `double` | false | false |
| Shipping Address - Latitude | `Shipping_Latitude` | `double` | false | false |
| Shipping Address - Longitude | `Shipping_Longitude` | `double` | false | false |
| Account Owner | `Owner` | `ownerlookup` | false | false |
| Rating | `Rating` | `picklist` | false | false |
| Account Name | `Account_Name` | `text` | false | true |
| Phone | `Phone` | `phone` | false | false |
| Fax | `Fax` | `text` | false | false |
| Parent Account | `Parent_Account` | `lookup` | false | false |
| Website | `Website` | `website` | false | false |
| Ticker Symbol | `Ticker_Symbol` | `text` | false | false |
| Account Type | `Account_Type` | `picklist` | false | false |
| Ownership | `Ownership` | `picklist` | false | false |
| Industry | `Industry` | `picklist` | false | false |
| Employees | `Employees` | `integer` | false | false |
| Annual Revenue | `Annual_Revenue` | `currency` | false | false |
| SIC Code | `SIC_Code` | `integer` | false | false |
| Created By | `Created_By` | `ownerlookup` | false | false |
| Modified By | `Modified_By` | `ownerlookup` | false | false |
| Created Time | `Created_Time` | `datetime` | false | false |
| Modified Time | `Modified_Time` | `datetime` | false | false |
| Last Activity Time | `Last_Activity_Time` | `datetime` | false | false |
| Account Number | `Account_Number` | `bigint` | false | false |
| Account Site | `Account_Site` | `text` | false | false |
| Tag | `Tag` | `text` | false | false |
| Record Id | `id` | `bigint` | false | false |
| Change Log Time | `Change_Log_Time__s` | `datetime` | false | false |
| Locked | `Locked__s` | `boolean` | false | false |
| Record Status | `Record_Status__s` | `picklist` | false | false |
| Description | `Description` | `textarea` | false | false |
| Account Image | `Record_Image` | `profileimage` | false | false |
| Billing Address | `Billing_Address` | `textarea` | false | false |
| Billing Address - City | `Billing_City` | `text` | false | false |
| Billing Address - Coordinates | `Billing_Coordinates` | `textarea` | false | false |
| Billing Address - Country / Region | `Billing_Country` | `picklist` | false | false |
| Billing Address - Flat / House No./ Building / Apartment Name | `Billing_Flat_House_No_Building_Apartment_Name` | `text` | false | false |
| Billing Address - State / Province | `Billing_State` | `picklist` | false | false |
| Billing Address - Street Address | `Billing_Street` | `text` | false | false |
| Billing Address - Zip / Postal Code | `Billing_Code` | `text` | false | false |
| Shipping Address | `Shipping_Address` | `textarea` | false | false |
| Shipping Address - City | `Shipping_City` | `text` | false | false |
| Shipping Address - Coordinates | `Shipping_Coordinates` | `textarea` | false | false |
| Shipping Address - Country / Region | `Shipping_Country` | `picklist` | false | false |
| Shipping Address - Flat / House No./ Building / Apartment Name | `Shipping_Flat_House_No_Building_Apartment_Name` | `text` | false | false |
| Shipping Address - State / Province | `Shipping_State` | `picklist` | false | false |
| Shipping Address - Street Address | `Shipping_Street` | `text` | false | false |
| Shipping Address - Zip / Postal Code | `Shipping_Code` | `text` | false | false |

</details>

<details>
<summary>Contacts — All 58 Metadata Fields (Click to expand)</summary>

| Display Label | API Name | Data Type | Custom | Required |
| --- | --- | --- | --- | --- |
| Mailing Address - Latitude | `Mailing_Latitude` | `double` | false | false |
| Mailing Address - Longitude | `Mailing_Longitude` | `double` | false | false |
| Other Address - Latitude | `Other_Latitude` | `double` | false | false |
| Other Address - Longitude | `Other_Longitude` | `double` | false | false |
| Contact Owner | `Owner` | `ownerlookup` | false | false |
| Lead Source | `Lead_Source` | `picklist` | false | false |
| First Name | `First_Name` | `text` | false | false |
| Last Name | `Last_Name` | `text` | false | true |
| Full Name | `Full_Name` | `text` | false | false |
| Account Name | `Account_Name` | `lookup` | false | false |
| Vendor Name | `Vendor_Name` | `lookup` | false | false |
| Email | `Email` | `email` | false | false |
| Title | `Title` | `text` | false | false |
| Department | `Department` | `text` | false | false |
| Phone | `Phone` | `phone` | false | false |
| Home Phone | `Home_Phone` | `phone` | false | false |
| Other Phone | `Other_Phone` | `phone` | false | false |
| Fax | `Fax` | `text` | false | false |
| Mobile | `Mobile` | `phone` | false | false |
| Date of Birth | `Date_of_Birth` | `date` | false | false |
| Assistant | `Assistant` | `text` | false | false |
| Asst Phone | `Asst_Phone` | `phone` | false | false |
| Reporting To | `Reporting_To` | `lookup` | false | false |
| Email Opt Out | `Email_Opt_Out` | `boolean` | false | false |
| Skype ID | `Skype_ID` | `text` | false | false |
| Unsubscribed Mode | `Unsubscribed_Mode` | `picklist` | false | false |
| Unsubscribed Time | `Unsubscribed_Time` | `datetime` | false | false |
| Created By | `Created_By` | `ownerlookup` | false | false |
| Created Time | `Created_Time` | `datetime` | false | false |
| Modified By | `Modified_By` | `ownerlookup` | false | false |
| Modified Time | `Modified_Time` | `datetime` | false | false |
| Salutation | `Salutation` | `picklist` | false | false |
| Secondary Email | `Secondary_Email` | `email` | false | false |
| Last Activity Time | `Last_Activity_Time` | `datetime` | false | false |
| Twitter | `Twitter` | `text` | false | false |
| Tag | `Tag` | `text` | false | false |
| Record Id | `id` | `bigint` | false | false |
| Change Log Time | `Change_Log_Time__s` | `datetime` | false | false |
| Locked | `Locked__s` | `boolean` | false | false |
| Record Status | `Record_Status__s` | `picklist` | false | false |
| Description | `Description` | `textarea` | false | false |
| Contact Image | `Record_Image` | `profileimage` | false | false |
| Mailing Address | `Mailing_Address` | `textarea` | false | false |
| Mailing Address - City | `Mailing_City` | `text` | false | false |
| Mailing Address - Coordinates | `Mailing_Coordinates` | `textarea` | false | false |
| Mailing Address - Country / Region | `Mailing_Country` | `picklist` | false | false |
| Mailing Address - Flat / House No./ Building / Apartment Name | `Mailing_Flat_House_No_Building_Apartment_Name` | `text` | false | false |
| Mailing Address - State / Province | `Mailing_State` | `picklist` | false | false |
| Mailing Address - Street Address | `Mailing_Street` | `text` | false | false |
| Mailing Address - Zip / Postal Code | `Mailing_Zip` | `text` | false | false |
| Other Address | `Other_Address` | `textarea` | false | false |
| Other Address - City | `Other_City` | `text` | false | false |
| Other Address - Coordinates | `Other_Coordinates` | `textarea` | false | false |
| Other Address - Country / Region | `Other_Country` | `picklist` | false | false |
| Other Address - Flat / House No./ Building / Apartment Name | `Other_Flat_House_No_Building_Apartment_Name` | `text` | false | false |
| Other Address - State / Province | `Other_State` | `picklist` | false | false |
| Other Address - Street Address | `Other_Street` | `text` | false | false |
| Other Address - Zip / Postal Code | `Other_Zip` | `text` | false | false |

</details>

<details>
<summary>Products — All 32 Metadata Fields (Click to expand)</summary>

| Display Label | API Name | Data Type | Custom | Required |
| --- | --- | --- | --- | --- |
| Record Status | `Record_Status__s` | `picklist` | false | false |
| Product Owner | `Owner` | `ownerlookup` | false | false |
| Product Name | `Product_Name` | `text` | false | true |
| Product Code | `Product_Code` | `text` | false | false |
| Vendor Name | `Vendor_Name` | `lookup` | false | false |
| Product Active | `Product_Active` | `boolean` | false | false |
| Manufacturer | `Manufacturer` | `picklist` | false | false |
| Product Category | `Product_Category` | `picklist` | false | false |
| Sales Start Date | `Sales_Start_Date` | `date` | false | false |
| Sales End Date | `Sales_End_Date` | `date` | false | false |
| Support Start Date | `Support_Start_Date` | `date` | false | false |
| Support End Date | `Support_Expiry_Date` | `date` | false | false |
| Created By | `Created_By` | `ownerlookup` | false | false |
| Modified By | `Modified_By` | `ownerlookup` | false | false |
| Created Time | `Created_Time` | `datetime` | false | false |
| Modified Time | `Modified_Time` | `datetime` | false | false |
| Tag | `Tag` | `text` | false | false |
| Record Id | `id` | `bigint` | false | false |
| Locked | `Locked__s` | `boolean` | false | false |
| Unit Price | `Unit_Price` | `currency` | false | false |
| Commission Rate | `Commission_Rate` | `currency` | false | false |
| Tax | `Tax` | `multiselectpicklist` | false | false |
| Taxable | `Taxable` | `boolean` | false | false |
| Usage Unit | `Usage_Unit` | `picklist` | false | false |
| Qty Ordered | `Qty_Ordered` | `double` | false | false |
| Quantity in Stock | `Qty_in_Stock` | `double` | false | false |
| Reorder Level | `Reorder_Level` | `double` | false | false |
| Handler | `Handler` | `ownerlookup` | false | false |
| Quantity in Demand | `Qty_in_Demand` | `double` | false | false |
| Description | `Description` | `textarea` | false | false |
| Product Image | `Record_Image` | `profileimage` | false | false |
| Last Activity Time | `Last_Activity_Time` | `datetime` | false | false |

</details>
