# Demo CRM Data Seeding Plan

## Objective

Create a deterministic, idempotent set of fictional UAE demonstration records in Zoho CRM for end-to-end CRM-to-Zoho Books testing without altering or overwriting existing `(Sample)` records.

## Deterministic Seed Marker

- **Marker:** `COMPLYANCE_DEMO_SEED_V1`
- Embedded in the `Description` field on every created demo record and paired with deterministic search criteria before any write occurs.

## Planned Records & Metadata-Verified Field Names

1. **Account (`Accounts`)**
   - `Account_Name`: `Complyance Demo Technologies`
   - `Billing_City`: `Dubai`, `Billing_Country`: `United Arab Emirates` (verified from `Accounts` metadata)
   - `Description`: `Fictional UAE demo account [COMPLYANCE_DEMO_SEED_V1]`
   - Search criteria: `(Account_Name:equals:Complyance Demo Technologies)`

2. **Contact (`Contacts`)**
   - `First_Name`: `Alex`, `Last_Name`: `Morgan`
   - `Email`: `alex.morgan.demo@complyance-demo.invalid` (fictional RFC 2606 `.invalid` domain)
   - `Phone`: `+971-50-000-0199`
   - `Account_Name`: `{ id: <demoAccountId> }`
   - `Description`: `Fictional demo contact [COMPLYANCE_DEMO_SEED_V1]`
   - Search criteria: `(Email:equals:alex.morgan.demo@complyance-demo.invalid)`

3. **Product (`Products`)**
   - `Product_Name`: `ERP Implementation Services`
   - `Product_Code`: `COMPLY-DEMO-ERP-001`
   - `Unit_Price`: `120000`
   - `Product_Active`: `true`
   - `Product_Category`: Selected dynamically from valid `Products.Product_Category` picklist metadata if present
   - `Description`: `Fictional demo product [COMPLYANCE_DEMO_SEED_V1]`
   - Search criteria: `(Product_Code:equals:COMPLY-DEMO-ERP-001)`

4. **Deal (`Deals`)**
   - `Deal_Name`: `Complyance ERP Implementation — Demo`
   - `Stage`: `Closed Won` (validated against `Deals.Stage` picklist metadata)
   - `Amount`: `120000`
   - `Closing_Date`: `2026-11-28` (`date`)
   - `Go_live_date`: `2026-12-15T09:00:00+04:00` (`datetime` in UAE GST `+04:00`)
   - `Account_Name`: `{ id: <demoAccountId> }`
   - `Contact_Name`: `{ id: <demoContactId> }`
   - `Integration_Status`: Selected dynamically from valid non-Synced picklist options (never `Synced` before Books synchronization)
   - `Description`: `Fictional demo deal for AED 120,000 + 5% VAT scenario [COMPLYANCE_DEMO_SEED_V1]`
   - Search criteria: `(Deal_Name:equals:Complyance ERP Implementation — Demo)`

5. **Deal ↔ Product Association (`Deals/{dealId}/Products` vs `Product_Details`)**
   - Verified against Zoho CRM v7 docs and live org metadata (`GET /crm/v7/settings/fields?module=Deals`, `GET /crm/v7/settings/layouts?module=Deals`, `GET /crm/v7/settings/related_lists?module=Deals`):
     - Standard `Deals` in this CRM org do **not** have a `Product_Details` subform field (`Product_Details` belongs to inventory modules: Quotes, Sales Orders, Invoices, Purchase Orders).
     - Instead, `Deals` exposes the standard `Products` related list (`href: "Deals/{ENTITYID}/Products"`, `status: "visible"`).
   - The seeder inspects `Deals` field metadata dynamically:
     - If `Product_Details` is absent (this org), it sets `Unit_Price: 120000` on the `Product` record, `Amount: 120000` on the `Deal`, checks `GET /crm/v7/Deals/{dealId}/Products`, and associates the Product via `PUT /crm/v7/Deals/{dealId}/Products` (`{ "data": [{ "id": "<productId>" }] }`).
     - If `Product_Details` is present in `Deals` metadata, it attaches `{ product: { id: "<productId>" }, quantity: 1, list_price: 120000 }` directly in `POST /crm/v7/Deals`.

## Safety & Recovery Guarantees

- **Dry-run by default:** Running without `--execute` performs read-only metadata and search checks only.
- **Idempotency / partial failure recovery:** Re-running `--execute` searches for each entity before creation and reuses any existing matching IDs without creating duplicates.
- **Auditability:** All API calls are logged through sanitized `ApiLog`; on `--execute`, returned CRM IDs (without secrets or unnecessary PII) are saved to `docs/demo-seed-result.json`.

## Execution Commands

```powershell
# Dry-run (default, read-only)
npm run seed:demo-crm

# Execute writes in Zoho CRM
npm run seed:demo-crm -- --execute
```
