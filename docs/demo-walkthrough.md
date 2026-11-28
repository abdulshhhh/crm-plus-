# Reviewer Demo Walkthrough, Zoho Production Cutover & Recording Plan

## 1. Zoho Production OAuth & Webhook Callback URLs

Replace `<APP_DOMAIN>` with your public HTTPS domain (never plain HTTP for webhooks):

| Integration Endpoint | Production URL | Notes |
|---|---|---|
| Zoho CRM OAuth Redirect URI | `https://<APP_DOMAIN>/api/oauth/crm/callback` | Configure in Zoho API Console (UAE `accounts.zoho.ae`) as a **separate** or additional redirect URI |
| Zoho Books OAuth Redirect URI | `https://<APP_DOMAIN>/api/oauth/zoho-books/callback` | Configure on the Zoho Books OAuth client (`170000552713`) |
| Zoho Books Webhook URL | `https://<APP_DOMAIN>/api/webhooks/zoho-books` | Enable `X-Zoho-Webhook-Signature` HMAC verification with `ZOHO_BOOKS_WEBHOOK_SECRET` |
| Zoho CRM Deal Lifecycle Webhook | `https://<APP_DOMAIN>/api/webhooks/zoho-crm` | Trigger on `Deals` Stage/Amount edits; pass `x-crm-webhook-secret: <CRM_WEBHOOK_SECRET>` |

### Safe OAuth Cutover Procedure
1. **Do NOT revoke or overwrite existing `http://localhost:4000/api/oauth/*/callback` tokens** until the EC2 HTTPS endpoint responds `200 OK` on `/health`.
2. Authorize the production instance via authenticated calls (`Authorization: Bearer <INTERNAL_API_KEY>`):
   - `GET https://<APP_DOMAIN>/api/oauth/crm/authorize`
   - `GET https://<APP_DOMAIN>/api/oauth/zoho-books/authorize`
3. Verify read-only connectivity without mutating records:
   - `GET https://<APP_DOMAIN>/api/connectivity/zoho` (with `INTERNAL_API_KEY`)
4. Only after `overallSuccess: true`, switch Zoho Books/CRM webhooks to the HTTPS production URLs.

---

## 2. Reviewer Access & Authentication Guide

- **Read-Only Operational Dashboard (`https://<APP_DOMAIN>` or local `http://localhost:5173`):**
  - `#overview`, `#deals`, `#collections`, `#logs`, `#deal/<crmDealId>` load live PostgreSQL financial metrics, aging buckets, and redacted API logs directly without embedding any secrets in frontend assets.
- **Protected Operator Actions (Require `INTERNAL_API_KEY`):**
  - Retrying a `FAILED` webhook `IntegrationEvent` (`#logs` -> Retry modal or `POST /api/finance/events/:id/retry`)
  - Resolving an `ON_HOLD` Deal (`#deal/<crmDealId>` -> Resolve Hold or `POST /api/finance/deals/:crmDealId/resolve-hold`)
  - Triggering manual reconciliation (`POST /api/webhooks/reconcile/zoho-books`)
  - Checking OAuth/connectivity (`/api/oauth/connections`, `/api/connectivity/zoho`)

---

## 3. End-to-End Demo Walkthrough Script (Non-Destructive)

> **Unregistered Demo Org & Non-Tax Simulation Notice:** Zoho Books UAE organization `170000552713` is an unregistered demo organization with VAT disabled and no TRN. Under `DEMO_TAX_MODE=DEMO_SIMULATED_VAT`, `taxAmount` is `AED 0.00` and no `tax_id` is sent to Zoho Books; the `AED 6,000.00` charge (`Demo-only VAT simulation (not a tax)`) is a demo-only simulated charge, **not** statutory UAE VAT and **not** a UAE Tax Invoice.

Preserved live UAE demo records (remain untouched unless explicit mutations are authorized):
- **Customer:** `Complyance Demo Technologies` (CRM `8626000000266001` ↔ Books `12406000000009002`)
- **Deal:** `Complyance ERP Implementation — Demo` (`8626000000268001`, Closed Won, `AED 120,000` subtotal + `AED 6,000` demo non-tax simulation = `AED 126,000`)
- **Sales Order:** `SO-00001` (`12406000000006171`)
- **Signing Invoice:** `INV-000001` (`12406000000006180`, `AED 63,000.00`, `PARTIALLY_PAID`)
- **Payment:** `PAY-1` (`12406000000006195`, `AED 20,000.00`; remaining balance `AED 43,000.00`)

CLI verification commands (all safe dry-runs by default):
```bash
npm run verify:demo-crm
npm run seed:demo-dataset -- --offline
npm run seed:demo-dataset
npm run sync:demo-customer
npm run sync:demo-sales-order
npm run invoice:signing
npm run invoice:process-due
npm run payment:demo
npm run reconcile:books
```

---

## 4. Concise 3–5 Minute Screen-Recording Plan

| Timestamp | View / Terminal | What to Show |
|---|---|---|
| `0:00 – 0:45` | Terminal + `#overview` | Explain problem statement (CRM `Closed Won` ↔ Books Sales Order, `50/30/20` milestones, explicit `DEMO_SIMULATED_VAT` tax separation showing `AED 120,000` contract + `AED 6,000` demo non-tax simulation = `AED 126,000`). Show Quota Guard circuit status card on Overview. |
| `0:45 – 1:45` | `#deals` & `#deal/8626000000268001` | Open `Complyance ERP Implementation — Demo` showing `SO-00001`, `INV-000001` (`AED 63,000` issued, `AED 20,000` paid, `AED 43,000` remaining), and persisted upcoming milestones (`2026-12-15` & `2027-03-15`), plus `ON_HOLD` operator resolution controls. |
| `1:45 – 2:30` | `#collections` & `#logs` | Show customer aging buckets calculated on unpaid balances and redacted `ApiLog` + `IntegrationEvent` rows (verifying zero leaked tokens/PII and `INTERNAL_API_KEY`-protected event retry). |
| `2:30 – 3:30` | Terminal (Dry-Runs) | Run `npm run seed:demo-dataset -- --offline` (`15` fictional customers / `20` scenarios), `npm run reconcile:books` (read-only zero-drift check), and inspect `docker-compose.prod.yml` architecture. |
| `3:30 – 4:15` | Terminal (`npm test`) | Run `npm run typecheck && npm test` showing all 18 test files / 80 tests (including schedule-only persistence, outbox recovery, quota circuit breaker, cross-deal payment reconciliation, API call efficiency, and HMAC signature validation). |
