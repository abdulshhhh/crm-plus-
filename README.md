# Complyance CRM ↔ Zoho Books Integration Platform

End-to-end financial integration platform connecting **Zoho CRM (UAE)** and **Zoho Books (UAE)** with idempotent Sales Order & milestone billing workflows, payment allocation tracking, HMAC-verified Books reverse sync, scheduled reconciliation, redacted API audit logging, and an operational React dashboard.

---

## 1. Problem Statement & Core Architecture

Sales teams manage deals in Zoho CRM (`Closed Won`), while finance issues Sales Orders, milestone invoices (`50% Signing / 30% Go-live / 20% 90 days post Go-live`), and customer payment allocations in Zoho Books. Without strict reliability boundaries, naive webhooks or retries cause duplicate orders/invoices, floating-point rounding drift, stale status overrides, and leaked OAuth tokens.

```text
[ React + Vite Dashboard ] ──> [ Express TypeScript API ] <── Webhooks (HMAC-SHA256) ── [ Zoho Books (UAE) ]
                                        │   ▲                                                   ▲
                                        ▼   │                                                   │
                               [ PostgreSQL (Prisma ORM) ] <──> [ BullMQ / Worker ] ────────────┘
                               (Outbox, IntegrationEvent,         (Milestone Scheduler &
                                ApiLog, Domain Models)             Reconciliation Worker)
```

For full component & sequence Mermaid diagrams, see [docs/architecture.md](docs/architecture.md) and [docs/sequence-diagrams.md](docs/sequence-diagrams.md).

---

## 2. Tech Stack

- **Backend API & Worker:** Node.js >= 20, Express, TypeScript, Prisma ORM, Zod, BullMQ (`ioredis`)
- **Database & Queue:** PostgreSQL 16, Redis 7
- **Frontend Console:** React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui-compatible primitives, Lucide icons
- **Testing:** Vitest, Supertest
- **Deployment:** Docker Compose, AWS EC2, Nginx, Caddy HTTPS reverse proxy

---

## 3. Main Features

- **Separate Encrypted Zoho OAuth2 Clients:** Independent CRM & Books UAE OAuth connections encrypted at rest with AES-256-GCM (`OAuthConnection`), buffered proactive refresh, and reactive HTTP `401` retry.
- **Ambiguity-Safe Customer Sync:** Deterministic matching by prior mapping -> exact TRN -> normalized company name (blocking ambiguous candidates into `CustomerMatchCandidate` for manual resolution).
- **Explicit Product Mapping (`ProductMapping`):** Rejects unmapped/inactive CRM items cleanly (`BLOCKED_UNMAPPED_ITEM`); never guesses SKUs.
- **Explicit Configurable VAT / Demo Tax Separation:** Supports `NATIVE_UAE_VAT` vs `DEMO_SIMULATED_VAT` using `Prisma.Decimal` half-up arithmetic. Never fabricates TRNs or mislabels simulated charges as statutory VAT.
- **Durable Outbox & Cross-Process Locking:** Write-ahead `UNKNOWN` state + `pg_advisory_xact_lock` + `OutboxEvent` lease prevents duplicate Books creations on timeouts or concurrent workers.
- **Persistent 50/30/20 Milestone Scheduling:** PostgreSQL-backed `OutboxEvent` schedule processed every 60s by `worker.ts` (never in-memory `setTimeout`).
- **Reverse Sync & Scheduled Reconciliation:** Verifies `X-Zoho-Webhook-Signature`, always fetches authoritative live Books records, ignores duplicate/stale events, handles partial/full payments, voids, 404 deletions, and unapplications, and writes back **only** integration-owned CRM Deal fields.
- **Operations Dashboard:** Overview KPIs, Deals tracker, Collections Aging (`Current`, `1–30`, `31–60`, `61–90`, `90+` days from unpaid balances), Deal Detail inspector, paginated redacted Integration Logs, and backend-authorized Event Retry.

---

## 4. Setup Instructions

### Prerequisites

- Node.js `>= 20` and npm `>= 10`
- Docker and Docker Compose (for local PostgreSQL 16 and Redis 7)

### 1) Install Dependencies & Generate Prisma Client

```bash
npm install
npm run prisma:generate
```

### 2) Configure Environment Variables

```bash
cp .env.example .env
```

Update `.env` with real values (never commit `.env`):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (`postgresql://postgres:...@localhost:5432/complyance_dev?schema=public`) |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL` | Redis target for BullMQ worker (`localhost:6379`) |
| `INTERNAL_API_KEY` | Bearer/x-api-key required for protected routes (`/api/oauth/*`, `/api/finance/events/:id/retry`, `/api/webhooks/reconcile/zoho-books`) |
| `OAUTH_ENCRYPTION_KEY` | 32-byte encryption key (`openssl rand -hex 32`) for AES-256-GCM token storage |
| `ZOHO_REGION`, `ZOHO_ACCOUNTS_URL`, `ZOHO_CRM_API_URL`, `ZOHO_BOOKS_API_URL` | Zoho UAE endpoints (`accounts.zoho.ae`, `www.zohoapis.ae/crm/v7`, `www.zohoapis.ae/books/v3`) |
| `ZOHO_CRM_CLIENT_ID`, `ZOHO_CRM_CLIENT_SECRET`, `ZOHO_CRM_REDIRECT_URI` | Zoho CRM OAuth app credentials |
| `ZOHO_BOOKS_CLIENT_ID`, `ZOHO_BOOKS_CLIENT_SECRET`, `ZOHO_BOOKS_REDIRECT_URI`, `ZOHO_BOOKS_ORGANIZATION_ID` | Zoho Books OAuth app credentials & Org ID (`170000552713` for demo org) |
| `DEMO_TAX_MODE` | `NATIVE_UAE_VAT` (safe default) or `DEMO_SIMULATED_VAT` / `SIMULATED` (required for VAT-disabled demo org) |
| `ZOHO_BOOKS_WEBHOOK_SECRET` | Shared HMAC-SHA256 secret token configured in Zoho Books Webhooks |
| `BOOKS_RECONCILIATION_INTERVAL_MS` | Scheduled reconciliation interval in ms (default `300000` / 5 min) |
| `VITE_API_BASE_URL` | Backend base URL for frontend (`http://localhost:4000`) |

### 3) Start Infrastructure & Apply Database Schema

```bash
npm run docker:up
npm run prisma:migrate
```

Verify PostgreSQL & Redis containers are healthy with `docker compose ps`.

### 4) OAuth Configuration

1. Start the backend (`npm run dev:backend`).
2. Call authenticated endpoints (`Authorization: Bearer <INTERNAL_API_KEY>`) to authorize both clients:
   - `GET /api/oauth/crm/authorize` -> complete Zoho consent -> `/api/oauth/crm/callback`
   - `GET /api/oauth/zoho-books/authorize` -> complete Zoho consent -> `/api/oauth/zoho-books/callback`
3. Verify status via `GET /api/oauth/connections` or `npm run verify:zoho`.

---

## 5. Running the Application & Worker

Run API and React frontend together:

```bash
npm run dev
```

Or run components individually:

```bash
# Express Backend API (http://localhost:4000)
npm run dev:backend

# React + Vite Dashboard (http://localhost:5173)
npm run dev:frontend

# BullMQ Worker (Milestone Invoice Scheduler + Zoho Books Reconciliation Scheduler)
npx tsx --tsconfig backend/tsconfig.json backend/src/worker.ts
```

### Dashboard Hash Routes (`http://localhost:5173`)

- `#overview` — Overall financial KPIs, VAT/demo separation card, invoice & payment status summaries
- `#deals` — Synchronized deals table with invoiced/collected progress bars and search/filter
- `#collections` — Customer-wise open receivable aging (`Current`, `1–30`, `31–60`, `61–90`, `90+` days)
- `#logs` — Paginated, redacted `ApiLog` browser & `IntegrationEvent` manual retry panel
- `#deal/<crmDealId>` — Deal Detail view (Sales Orders, Milestones, Invoices, Payments/Allocations, Event History)

---

## 6. Running Tests & Quality Checks

All automated Vitest tests use mocked Zoho APIs / repositories and perform **zero** live CRM or Books writes:

```bash
npm run typecheck
npm run build
npm test
npm run prisma:validate
```

---

## 7. Demo Account Configuration & Walkthrough

### Preserved Live Demo Records

- **Customer:** `Complyance Demo Technologies` (CRM `8626000000266001` ↔ Books `12406000000009002`)
- **Product:** `ERP Implementation Services` (`COMPLY-DEMO-ERP-001`, CRM `8626000000264006` ↔ Books `12406000000006149`)
- **Deal:** `Complyance ERP Implementation — Demo` (`8626000000268001`, `Closed Won`, `AED 120,000` subtotal + `AED 6,000` **Demo-only non-tax simulation charge** = `AED 126,000`, `Go_live_date: 2026-12-15`)
- **Sales Order:** `SO-00001` (`12406000000006171`, `OPEN`)
- **Signing Invoice:** `INV-000001` (`12406000000006180`, `AED 63,000.00`, `PARTIALLY_PAID`)
- **Payment:** `PAY-1` (`12406000000006195`, `AED 20,000.00`, remaining balance `AED 43,000.00`)
- **Scheduled Milestones:** Go-live (`AED 37,800.00` on `2026-12-15`), Final (`AED 25,200.00` on `2027-03-15`)

### CLI Walkthrough Commands (Dry-Run by Default)

All operational CLIs default safely to **dry-run mode** and require explicit `--execute` to mutate external systems:

```bash
# 1. Verify CRM demo records (read-only)
npm run verify:demo-crm

# 2. Preview 15-customer / 20-deal V2 CRM fixture seed plan (dry-run; --offline skips live CRM search)
npm run seed:demo-dataset -- --offline
npm run seed:demo-dataset

# 3. Preview customer, Sales Order, milestone invoice, and payment workflows (dry-run)
npm run sync:demo-customer
npm run sync:demo-sales-order
npm run invoice:signing
npm run invoice:process-due
npm run payment:demo

# 4. Run read-only Books <-> DB <-> CRM reconciliation check
npm run reconcile:books
```

*(Append `-- --execute` only when intentionally authorized to run live CRM or Books mutations.)*

---

## 8. Known Limitations

1. **UAE VAT Disabled in Demo Org:** Org `170000552713` has VAT disabled (`is_tax_enabled: false`, `taxes: []`), so live transactions operate explicitly in `DEMO_SIMULATED_VAT` (`Demo-only VAT simulation (not a tax)`) rather than claiming statutory UAE Tax Invoices.
2. **Production Deployment:** The application is deployed on AWS EC2 in the Mumbai region using Docker Compose, PostgreSQL, Redis, the backend API, worker, Nginx, and Caddy-managed HTTPS. The public dashboard and health endpoint are available at `https://13.127.249.240.nip.io`. Zoho live financial mutations remain subject to explicit operator authorization.
3. **15-Customer / 20-Deal V2 Dataset Staged in Dry-Run:** Verified offline and via live read-only Zoho CRM `GET` search (`docs/demo-dataset-v2-live-dryrun-report.json`); bulk Zoho writes are held behind explicit `--execute` operator authorization.

---

## 9. Deployment Instructions (AWS EC2 Reference)

Production Docker, Nginx, HTTPS Caddy, and EC2 bootstrap definitions live in the repository:

- `docker-compose.prod.yml` — full 7-service production stack (`postgres`, `redis`, one-shot `migrate`, `backend`, `worker`, `frontend`, `caddy` HTTPS reverse proxy) with internal network isolation, persistent volumes, log rotation, and container healthchecks
- `infrastructure/docker/backend.Dockerfile` — multi-stage non-root backend API (`backend/dist/server.js`) and BullMQ worker (`backend/dist/worker.js`) image
- `infrastructure/docker/frontend.Dockerfile` + `infrastructure/docker/nginx.conf` — Nginx serving static `frontend/dist` (`VITE_API_BASE_URL=/`) and reverse-proxying `/api/` and `/health` to `backend:4000`
- `infrastructure/docker/Caddyfile` — automatic Let's Encrypt HTTPS TLS termination & HTTP->HTTPS redirect
- `infrastructure/ec2/bootstrap.sh` & `infrastructure/ec2/README.md` — single-node EC2 provisioning, UFW/firewalld rules, AWS SSM Parameter Store / secure `.env.prod` secret injection, and verification guide
- `render.yaml`, `frontend/vercel.json`, & `docs/zero-cost-deployment.md` — **₹0 no-card public demo alternative** (Vercel Hobby frontend + Render Free Web Service with `WORKER_MODE=http-cron` + Neon Free PostgreSQL + `POST /api/webhooks/jobs/tick` external HTTP scheduler, preserving `docker-compose.prod.yml` / BullMQ untouched)
- `docs/demo-walkthrough.md` — Zoho production OAuth & webhook callback URLs, reviewer walkthrough script, and 3–5 minute recording plan

*(Do not bake `.env` or `.env.prod` into Docker images; inject secrets at runtime via AWS SSM Parameter Store or `chmod 600 .env.prod`.)*

---

## 10. Security Notes

- **Zero Browser Secrets:** `INTERNAL_API_KEY` is never exposed via `VITE_*` variables or bundled into JS. The dashboard accepts an operator key purely in React memory when clicking `Retry` on eligible `FAILED` integration events.
- **Redacted Logging:** Authorization headers, OAuth tokens, webhook secrets, and personal contact fields are scrubbed in `ApiLog`, `IntegrationEvent`, and error responses.
- **Additional Documentation Index:**
  - [docs/architecture.md](docs/architecture.md)
  - [docs/sequence-diagrams.md](docs/sequence-diagrams.md)
  - [docs/field-mapping.md](docs/field-mapping.md)
  - [docs/assignment-scenario-answers.md](docs/assignment-scenario-answers.md)
  - [docs/milestone-scheduling.md](docs/milestone-scheduling.md)
  - [docs/security-and-reliability.md](docs/security-and-reliability.md)
  - [docs/books-webhooks-and-reconciliation.md](docs/books-webhooks-and-reconciliation.md)
  - [docs/scenario-verification-matrix.md](docs/scenario-verification-matrix.md)
  - [docs/api-efficiency-report.md](docs/api-efficiency-report.md)
