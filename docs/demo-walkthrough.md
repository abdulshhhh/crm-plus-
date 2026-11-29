# Reviewer Demo Walkthrough, Zoho Production Cutover & Recording Plan

## 1. Zoho Production OAuth & Webhook Callback URLs

Production domain: `https://13.127.249.240.nip.io` (or replace `<APP_DOMAIN>` with your custom HTTPS domain).

| Integration Endpoint | Production URL | Notes |
|---|---|---|
| Zoho CRM OAuth Redirect URI | `https://13.127.249.240.nip.io/api/oauth/crm/callback` | Configure in Zoho API Console (UAE `accounts.zoho.ae`) |
| Zoho Books OAuth Redirect URI | `https://13.127.249.240.nip.io/api/oauth/zoho-books/callback` | Configure on Zoho Books OAuth client (Org `170000552713`) |
| Zoho Books Webhook URL | `https://13.127.249.240.nip.io/api/webhooks/zoho-books` | Enable `X-Zoho-Webhook-Signature` HMAC verification with `ZOHO_BOOKS_WEBHOOK_SECRET` |
| Zoho CRM Deal Lifecycle Webhook | `https://13.127.249.240.nip.io/api/webhooks/zoho-crm` | Trigger on `Deals` Stage/Amount edits; pass `x-crm-webhook-secret` |

### Safe OAuth Cutover Procedure
1. **Do NOT revoke or overwrite existing production OAuth tokens** while the HTTPS endpoint responds `200 OK` on `/health`.
2. Authorize via authenticated calls (`Authorization: Bearer <INTERNAL_API_KEY>`):
   - `GET https://13.127.249.240.nip.io/api/oauth/crm/authorize`
   - `GET https://13.127.249.240.nip.io/api/oauth/zoho-books/authorize`
3. Verify read-only connectivity without mutating records:
   - `GET https://13.127.249.240.nip.io/api/connectivity/zoho` (with `INTERNAL_API_KEY`)

---

## 2. Reviewer Access & Authentication Guide

- **Read-Only Operational Dashboard (`https://13.127.249.240.nip.io` or local `http://localhost:5173`):**
  - `#overview`, `#deals`, `#collections`, `#logs`, `#deal/<crmDealId>` load live PostgreSQL financial metrics, aging buckets, and redacted API logs directly without embedding any secrets in frontend assets.
- **Protected Operator Actions (Require `INTERNAL_API_KEY` entered only in React memory or Bearer header):**
  - Retrying a `FAILED` webhook `IntegrationEvent` (`#logs` -> Retry modal or `POST /api/finance/events/:id/retry`)
  - Resolving an `ON_HOLD` Deal (`#deal/<crmDealId>` -> Resolve Hold or `POST /api/finance/deals/:crmDealId/resolve-hold`)
  - Triggering manual reconciliation (`POST /api/webhooks/reconcile/zoho-books`)
  - Checking OAuth/connectivity (`/api/oauth/connections`, `/api/connectivity/zoho`)

---

## 3. Preserved Live Demo Baselines (Non-Destructive Notice)

> **Unregistered Demo Org & Non-Tax Simulation Notice:** Zoho Books UAE organization `170000552713` is an unregistered demo organization with VAT disabled (`is_tax_enabled: false`) and no TRN. Under `DEMO_TAX_MODE=DEMO_SIMULATED_VAT`, actual `taxAmount` is `AED 0.00` and no `tax_id` is sent to Zoho Books; the `AED 6,000.00` charge (`Demo-only VAT simulation (not a tax)`) is a demo-only simulated charge, **not** statutory UAE VAT and **not** a UAE Tax Invoice.

Preserved live UAE demo deals (never delete, reset, or disturb):
1. **Original Demo Deal (`8626000000268001`):**
   - Customer: `Complyance Demo Technologies` (CRM `8626000000266001` / Contact `8626000000267001` ↔ Books `12406000000009002`)
   - Sales Order: `SO-00001` (`12406000000006171`, `AED 126,000.00` gross = `120,000` subtotal + `6,000` demo non-tax simulation)
   - Signing Invoice: `INV-000001` (`12406000000006180`, `AED 63,000.00`), Payment: `PAY-1` (`12406000000006195`, `AED 20,000.00`; remaining `AED 43,000.00`)
   - Scheduled Milestones: `GO_LIVE` (`AED 37,800.00`, `2026-12-15`) & `FINAL` (`AED 25,200.00`, `2027-03-15`) — remain scheduled future-dated.
2. **Dual-Invoice Demo Deal (`8626000000271003`):**
   - Customer: `Complyance Dual-Invoice Sandbox LLC` (CRM `8626000000264008` / Contact `8626000000268011` ↔ Books `12406000000006216`)
   - Sales Order: `SO-00002` (`12406000000009030`, `OPEN`, `AED 126,000.00` gross)
   - Two Issued Invoices on the same SO: `INV-000002` (`12406000000006227`, `SIGNING` `AED 63,000.00`) + `INV-000003` (`12406000000009047`, `GO_LIVE` `AED 37,800.00`, `DRAFT`)
   - Partial Payment: `PAY-2` (`12406000000006252`, `AED 10,000.00`), `80.00%` invoiced (`AED 100,800.00`), `AED 25,200.00` uninvoiced (`FINAL` scheduled `2027-01-30`).

---

## 4. Eleven-Step Demo Walkthrough & Recording Checklist

Because screen/video recording cannot be captured by headless CLI tooling, use this step-by-step script and checklist during your 3–5 minute screen recording:

| Step | Topic | Screen / Action to Show | Expected Evidence |
|---|---|---|---|
| **1** | CRM Closed Won deal | Show Zoho CRM Deal `8626000000268001` / `8626000000271003` (`Stage = Closed Won`, `Go_live_date`, associated `COMPLY-DEMO-ERP-001`) | CRM fields + integration-owned metrics strip |
| **2** | Customer matching | Run `npm run sync:demo-customer -- --dry-run` (or inspect `CustomerMatchStatus` rules in `customerSyncService.ts`) | Exact mapping reuse / TRN / normalized name ambiguity rules |
| **3** | Sales Order creation | Show `SO-00001` (`12406000000006171`) & `SO-00002` (`12406000000009030`) on `#deal/8626000000271003` | `AED 120,000` subtotal + `AED 6,000` demo non-tax simulation (`DEMO_SIMULATED_VAT`) |
| **4** | Milestone invoices | On `#deal/8626000000271003`, highlight `50/30/20` schedule (`SIGNING` `INV-000002` `63,000` + `GO_LIVE` `INV-000003` `37,800` against `SO-00002`, `FINAL` future-dated `2027-01-30`) | Two issued invoices linked to one SO (`80.00%` invoiced) |
| **5** | Partial payment | Show `PAY-1` (`AED 20,000` on `INV-000001`) and `PAY-2` (`AED 10,000` on `INV-000002`) | Accurate remaining invoice balances (`43,000` and `53,000`) |
| **6** | Reverse sync | Run `npm run reconcile:books` dry-run (or `GET /api/finance/overview`) | Zero drift on unchanged deals (`crmUpdatesPerformed: 0`) |
| **7** | Deal financial metrics | Open `#deals` and `#deal/8626000000271003` | `Sales Order Total`, `Invoiced %`, `Collected %`, `Unpaid`, `Uninvoiced`, `Overdue`, `Next Due` |
| **8** | Collections aging | Open `#collections` | `Current`, `1–30 d`, `31–60 d`, `61–90 d`, `90+ d`, oldest unpaid invoice, and related deals |
| **9** | API logs | Open `#logs`, filter by Deal ID (`8626000000271003`), expand one entry | `correlationId`, `durationMs`, `providerCode`, and `[REDACTED]` headers/PII |
| **10** | Ambiguous customer & unmapped product | Run `npm run seed:demo-dataset -- --offline` & `npm run sync:demo-dataset -- --sync-mappings --dry-run` (or inspect `S13`/`S14` tests in `tests/scenarioMatrix.test.ts`) | `S13` blocked (`AMBIGUOUS`), `S14` (`COMPLY-UNMAPPED-V2-014`) blocked (`BLOCKED_PRODUCT_MAPPING`) |
| **11** | Idempotent second sync & test proof | Run `npm run sync:demo-sales-order -- --dry-run`, `npm run typecheck`, and `npm test` | `EXISTING_MAPPING` with zero duplicate creates and full passing Vitest suite |
