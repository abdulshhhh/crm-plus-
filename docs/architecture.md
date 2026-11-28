# System Architecture

Complyance Integration Platform is implemented as a modular monolith in TypeScript backed by PostgreSQL (Prisma ORM) and Redis (BullMQ), connecting **Zoho CRM (UAE)** and **Zoho Books (UAE)**.

## Component Architecture Diagram

```mermaid
flowchart LR
  CRM["Zoho CRM (UAE)"]
  FE["Frontend Dashboard (React + Vite)"]
  API["Backend Express API (Modular Monolith)"]
  PG[("PostgreSQL (Prisma ORM)")]
  OUTBOX[("OutboxEvent & IntegrationEvent")]
  REDIS[("Redis + BullMQ Scheduler")]
  WORKER["Background Worker (worker.ts)"]
  OAUTH["OAuth Token Service (AES-256-GCM)"]
  APILOG["API Log Service (Redacted ApiLog)"]
  WEBHOOK["Webhook Ingestion (/api/webhooks/zoho-books & /zoho-crm)"]
  REVSYNC["Reverse Sync & Reconciliation Service"]
  BOOKS["Zoho Books (UAE)"]

  CRM -->|"Closed Won & Deal/Account Read"| API
  CRM -->|"Lifecycle Webhooks (Deal Reopen / Amount)"| WEBHOOK
  FE -->|"Overview / Deals / Collections / Logs"| API
  API -->|"Writes Domain & Lease State"| PG
  API -->|"Persists Durable Jobs"| OUTBOX
  API -->|"Logs Every External Call"| APILOG
  APILOG --> PG
  API -->|"Encrypted Token Refresh"| OAUTH
  OAUTH --> PG
  OUTBOX --> REDIS
  REDIS -->|"Triggers Due Jobs & Cron"| WORKER
  WORKER -->|"Dispatches Forward Sync & UNKNOWN Recovery"| BOOKS
  WORKER -->|"Runs Scheduled Reconciliation"| REVSYNC
  BOOKS -->|"Webhook Events (HMAC-SHA256)"| WEBHOOK
  WEBHOOK -->|"Deduplicate & Store"| OUTBOX
  WEBHOOK --> REVSYNC
  REVSYNC -->|"Fetch Authoritative State"| BOOKS
  REVSYNC -->|"Update Integration Fields Only"| CRM
  API -->|"Forward Sync (Customer / SO / Invoice / Payment)"| BOOKS
  BOOKS -->|"Authoritative Read-Back"| API
```

## Core Subsystems

- **Express Backend API (`backend/src/`):** Exposes health, OAuth management, connectivity verification, financial overview/aging/logs/hold-resolution endpoints (`/api/finance/*`), and authenticated Zoho Books & Zoho CRM webhooks & reconciliation triggers (`/api/webhooks/*`).
- **PostgreSQL & Prisma (`prisma/schema.prisma`):** Stores normalized financial domain models (`Customer`, `Deal`, `SalesOrder`, `Milestone`, `Invoice`, `Payment`, `PaymentAllocation`, `ProductMapping`), audit/reliability tables (`OutboxEvent`, `IntegrationEvent`, `ApiLog`, `SyncLock`), and encrypted `OAuthConnection` tokens.
- **OAuth Token Service (`oauthTokenService.ts`):** Manages separate Zoho CRM and Zoho Books OAuth2 clients using AES-256-GCM encryption at rest and proactive buffered refresh.
- **API Log Service & Quota Guard (`apiLogWriter.ts`, `zohoQuotaGuard.ts`, `zohoHttpClient.ts`):** Records every Zoho HTTP call with `correlationId`, `idempotencyKey`, latency, retry count, and multi-layer secret/PII redaction, enforces `429` / `Retry-After` persistent quota cooldown pauses, and prunes expired logs per `API_LOG_RETENTION_DAYS`.
- **Worker & Redis/BullMQ (`worker.ts`):** Runs persistent database-backed schedulers:
  1. `milestone-invoice-scheduler` (60s poll against PostgreSQL `OutboxEvent` due timestamps).
  2. `books-reconciliation-scheduler` (300s default interval reconciling missed webhooks, cross-deal allocations, and CRM drift).
  3. `forward-unknown-outbox-recovery` (`outboxRecoveryService`, reconciling stale `UNKNOWN` forward operations via Zoho Books `GET` before allowing retries and pruning expired `ApiLog` rows).
- **Frontend Dashboard (`frontend/src/`):** Single-page operational console with Overview (including Quota Guard status), Deals, Collections Aging, Integration Logs & Event Retry, and Deal Detail (including `ON_HOLD` resolution) views.
