# Zero-Cost (₹0) Public Demo Architecture & Tradeoffs

This document captures the **₹0, zero-credit-card public demo architecture** as a strict cost-free alternative to single-node AWS EC2 production hosting ([docker-compose.prod.yml](../docker-compose.prod.yml)).

> **Direct Feasibility Finding:** A fully functional, continuously running always-on architecture (`React + Express + always-on BullMQ worker + Redis + non-sleeping PostgreSQL`) **cannot** be hosted at ₹0 without a credit card or sleep behavior. Every genuine free-tier provider enforces spin-down, compute-hour suspension, 30-day database deletion, or command caps on BullMQ idle polling.

---

## 1. Selected Free Providers (Zero Credit Card Required)

| Layer | Selected ₹0 Provider | Why Chosen Over Alternatives |
|---|---|---|
| **Frontend (React + Vite)** | **Vercel Hobby** (`frontend/vercel.json`) | ₹0, **no credit card required**, automatic HTTPS TLS, global CDN, serves pure static SPA (`frontend/dist`) |
| **Backend API (`Express`)** | **Render Free Web Service** (`render.yaml`) | ₹0, **no credit card required**, `750` free instance hours/month, auto-HTTPS (`https://<app>.onrender.com`), `WORKER_MODE=http-cron` |
| **PostgreSQL (`Prisma`)** | **Neon Free Tier** | ₹0, **no credit card required**, does **not** expire (unlike Render Free Postgres, which deletes data after 30 days), `1 GB` storage, supports `pg_advisory_xact_lock` |
| **Scheduling & Reconciliation** | **HTTP Cron (`cron-job.org` or GitHub Actions `schedule`) -> `POST /api/webhooks/jobs/tick`** | Triggers PostgreSQL-backed due milestones, `UNKNOWN` recovery, reconciliation, and log pruning without Upstash `500K` monthly command exhaustion or paid worker plans |

---

## 2. Verified Free-Tier Restrictions

- **Render Free Tier:**
  - Web Services **spin down after 15 minutes of inactivity** (~1 minute cold-start delay on next HTTP hit).
  - Workspace allowance: `750` free instance hours/month, `5 GB` bandwidth, `512 MB` RAM / `0.1` CPU, no persistent local disk.
  - **Free PostgreSQL expires 30 days after creation** (+14-day grace period, then permanently deleted).
  - **Background Workers & Cron Jobs have NO free tier** (start at `$7/month` Starter plan + require credit card verification).
- **Neon PostgreSQL Free Tier:**
  - **No credit card required**; database persists indefinitely within storage bounds.
  - Limits: **`100 CU-hours/month`** compute (`0.25–2 CU`), **`1 GB` storage**, `5 GB` egress, 6-hour restore window.
  - **Mandatory scale-to-zero after 5 minutes of inactivity** (brief cold-start wake delay on first query; exceeding `100 CU-hours` suspends compute until next month reset).
- **Upstash Redis Free Tier (Why Avoided for Always-On BullMQ):**
  - `500,000` commands/month, `250 MB` storage, `10 GB` bandwidth, requires TLS (`rediss://`).
  - BullMQ's continuous idle polling (`BRPOP`, heartbeats, delayed queues) exhausts the `500K` monthly pool in hours/days (`ERR max monthly request limit exceeded`), making always-on BullMQ unviable on Upstash Free.
- **Koyeb Free Tier (Excluded):**
  - Requires credit card verification (`$29` temporary pre-auth hold), scales to zero after 1 hour idle, and prohibits Worker services on free instances.
- **Vercel Hobby Tier:**
  - **No credit card required**, automatic HTTPS, `300s` serverless function limit, legacy crons restricted to once/day (Schedules beta capped at 15-min intervals / 5,000 runs). Used strictly for static React hosting here.

---

## 3. Implemented Minimal Compatibility Changes (Dual-Mode Preserved)

The repository supports **both** modes cleanly from one codebase:
- **Production Mode (`WORKER_MODE=bullmq`, default):** Existing `docker-compose.prod.yml`, Redis `redis://`, and continuous BullMQ `worker.ts` remain **completely unchanged**.
- **Zero-Cost HTTP-Cron Mode (`WORKER_MODE=http-cron`):**
  1. **`POST /api/webhooks/jobs/tick` (`backend/src/modules/reconciliation/scheduledJobsService.ts` & `webhook.routes.ts`):**
     - Protected by `requireApiAuth` (`INTERNAL_API_KEY`).
     - Protected against concurrent overlapping runs using both an in-process single-flight guard and a PostgreSQL advisory lock lease (`system:scheduled-jobs-tick`), returning HTTP `409` if already running.
     - Respects `zohoQuotaGuard`, runs sequentially: due milestone invoices -> `UNKNOWN` outbox recovery -> Books reconciliation -> `ApiLog` retention pruning, isolates step errors without hiding failures (HTTP `500` `PARTIAL_FAILURE` / `FAILED`), and returns strictly sanitized metrics (never tokens, secrets, PII, or stack traces).
  2. **Redis TLS + Worker Guard (`backend/src/lib/redis.ts` & `backend/src/worker.ts`):**
     - `buildRedisConnectionOptions()` enables `tls: {}` automatically for `rediss://` URLs while leaving `redis://` unchanged.
     - Setting `WORKER_MODE=http-cron` prevents `worker.ts` from opening BullMQ Redis connections; `server.ts` never starts BullMQ workers automatically.
  3. **Host Blueprints:** Added [render.yaml](../render.yaml) (zero hardcoded secrets) and [frontend/vercel.json](../frontend/vercel.json) (SPA rewrite + security headers).

---

## 4. Exact ₹0 Deployment Steps (Manual Approval Required Before External Execution)

1. **Create Neon PostgreSQL Database (No Card):**
   - Provision a free project in Neon (Frankfurt `eu-central-1` or US), copy the SSL connection string (`?sslmode=require`).
2. **Deploy Backend Express API on Render Free Web Service (No Card):**
   - Connect GitHub repo `abdulshhhh/crm-plus-` using [render.yaml](../render.yaml) (**Free Web Service**).
   - Set **server-side** environment variables in Render (`sync: false` keys):
     - `DATABASE_URL` (Neon connection string)
     - `INTERNAL_API_KEY` (fresh 64-hex secret via `openssl rand -hex 32`)
     - `OAUTH_ENCRYPTION_KEY` (fresh 64-hex secret via `openssl rand -hex 32`)
     - `CORS_ORIGIN=https://<your-vercel-app>.vercel.app`
     - `ZOHO_CRM_CLIENT_ID`, `ZOHO_CRM_CLIENT_SECRET`, `ZOHO_CRM_REDIRECT_URI=https://<render-app>.onrender.com/api/oauth/crm/callback`
     - `ZOHO_BOOKS_CLIENT_ID`, `ZOHO_BOOKS_CLIENT_SECRET`, `ZOHO_BOOKS_REDIRECT_URI=https://<render-app>.onrender.com/api/oauth/zoho-books/callback`, `ZOHO_BOOKS_ORGANIZATION_ID=170000552713`
     - `ZOHO_BOOKS_WEBHOOK_SECRET`, `CRM_WEBHOOK_SECRET`
   - Start command runs `npm run prisma:migrate:deploy && npm --workspace=backend run start` with `WORKER_MODE=http-cron` (and build runs `npm ci --include=dev && npm run prisma:generate && npm run build:backend` because `NODE_ENV=production` is set).
3. **Deploy Frontend on Vercel Hobby (No Card):**
   - Import `frontend/` root directory on Vercel Hobby using [frontend/vercel.json](../frontend/vercel.json).
   - Set **`VITE_API_BASE_URL=https://<render-app>.onrender.com`** (public URL only — **never** place `INTERNAL_API_KEY`, OAuth secrets, or database URLs in Vercel env vars).
4. **Configure Zoho UAE OAuth & Webhooks:**
   - Add `https://<render-app>.onrender.com/api/oauth/crm/callback` and `https://<render-app>.onrender.com/api/oauth/zoho-books/callback` as **additional** redirect URIs in Zoho API Console (preserving `localhost` connections until production connectivity passes).
   - Authorize OAuth with `Authorization: Bearer <INTERNAL_API_KEY>`, verify `GET /api/connectivity/zoho`, and register HTTPS webhooks.
5. **Configure Free External Scheduler (No Card):**
   - Configure `cron-job.org` or GitHub Actions `schedule` (every 30–60 min) to send `POST https://<render-app>.onrender.com/api/webhooks/jobs/tick` with `Authorization: Bearer <INTERNAL_API_KEY>`.

---

## 5. Worker Scheduling & Webhook Reliability Assessment (`₹0` Demo vs Production)

- **Webhooks (`Moderate — Best-Effort for Demo Only`):** If Render Free is asleep (15 min idle, ~50–60s cold start) and Neon scaled to zero (5 min idle, ~1–2s wake), Zoho's webhook delivery may time out on cold requests. Zero financial corruption occurs because idempotent keys + periodic `/api/webhooks/jobs/tick` reconciliation fetch missed events authoritatively via Zoho Books `GET` APIs.
- **Worker Scheduling (`Coarse 30–60 Min Intervals`):** Replacing 60s continuous BullMQ with 30–60 min HTTP cron keeps Neon inside `100 CU-hours/mo` and Render inside `750 hrs/mo`, with up to 30–60 min delay on automated scheduled milestone checks.
- **Database Safety:** Local PostgreSQL (`complyance_dev`) and live demo Zoho records (`8626000000268001` / `SO-00001` / `INV-000001` / `12406000000006195`) remain untouched.
