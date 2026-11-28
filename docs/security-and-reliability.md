# Security and Reliability Controls

## 1. OAuth Refresh and Encrypted Token Storage

- **Separate OAuth Clients:** Zoho CRM (`OAuthProvider.CRM`) and Zoho Books (`OAuthProvider.ZOHO_BOOKS`) maintain independent client IDs, secrets, scopes, and regional API base URLs in `OAuthConnection`.
- **AES-256-GCM at Rest:** `backend/src/modules/oauth/tokenCrypto.ts` encrypts `accessTokenCiphertext` and `refreshTokenCiphertext` using `OAUTH_ENCRYPTION_KEY` (32-byte key + `encryptionKeyVersion` tracking for rotation).
- **Proactive Buffered Refresh:** `oauthTokenService.getValidAccessToken` refreshes expiring tokens ahead of `OAUTH_TOKEN_REFRESH_BUFFER_SECONDS` (`300s`) and uses in-process single-flight coordination + PostgreSQL transactional lock checks to prevent refresh races.
- **Reactive `401` Recovery:** `zohoHttpClient` automatically triggers one `forceRefresh: true` attempt when Zoho responds with HTTP `401`, logs the event in `ApiLog`, and replays the request transparently.

## 2. Secret and PII Redaction

- **`redaction.ts`:** Strips `Bearer`, `Zoho-oauthtoken`, `Basic` headers, secret query params (`access_token`, `refresh_token`, `client_secret`, `webhook_secret`, `api_key`, `password`, `code`), and URL embedded credentials (`https://user:pass@...`).
- **Defense-in-Depth Dashboard Scrubbing:** Both `apiLogWriter` (at write time) and `dashboardService.ts` (`serializeApiLog` / `serializeIntegrationEvent` at read time) redact credentials **and** sensitive personal fields (`email`, `phone`, `mobile`, `address`, `trn`, `tax_id`) before returning data to React.
- **Operator Auth Isolation:** Administrative actions (`POST /api/finance/events/:id/retry`, `POST /api/webhooks/reconcile/zoho-books`, `/api/oauth/*`) are guarded by `requireApiAuth` (`INTERNAL_API_KEY`). No `INTERNAL_API_KEY` or `VITE_*` secret is bundled into the frontend build.

## 3. Idempotency & Uncertainty Handling (`UNKNOWN` Write-Ahead State)

Every mutating external Zoho Books workflow uses deterministic keys:
- Customer: `books-customer:<orgId>:<crmAccountId>`
- Sales Order: `books-salesorder:<orgId>:<crmDealId>`
- Milestone Invoice: `books-invoice:<orgId>:<crmDealId>:<MILESTONE_TYPE>`
- Customer Payment: `books-payment:<orgId>:<zohoInvoiceId>:<sequence>`
- Inbound Webhook: `books-webhook:ext:<externalEventId>` or `books-webhook:sha256:<digest>`

Before sending any `POST`, services persist `payload.outcome = 'UNKNOWN'` in `OutboxEvent`. Mutating `POST`/`PUT` requests run with `retryTransient: false` in `zohoHttpClient`. If a network timeout or 5xx occurs, bounded search reconciliation queries Zoho Books before ever giving up, and any unresolved `UNKNOWN` state **blocks subsequent runs from issuing a duplicate `POST`**.

## 4. PostgreSQL Advisory Locks & Outbox/Inbox Patterns

- **Cross-Process Mutex (`pg_advisory_xact_lock`):** `customerSyncService`, `salesOrderSyncService`, `milestoneInvoiceService`, `paymentSyncService`, and `reverseSyncService` synchronize lease acquisition inside PostgreSQL transactions using two-arg `pg_advisory_xact_lock(hashtext(namespace), hashtext(key))`.
- **Leased Workers (`OutboxEvent`):** Leases carry `lockedBy`, `lockedAt`, and `lockExpiresAt` (`60,000 ms`) so crashed workers do not deadlock queues permanently.
- **Inbox (`IntegrationEvent`):** Inbound Zoho Books webhooks record redacted snapshots in `IntegrationEvent` with unique `[source, externalEventId]` and `idempotencyKey` constraints, deduplicating repeat deliveries (`DUPLICATE_EVENT`) and rejecting older timestamps (`STALE_EVENT`).

## 5. Webhook Signature Verification

- `POST /api/webhooks/zoho-books` captures exact raw UTF-8 body bytes (`req.rawBody`) and validates `X-Zoho-Webhook-Signature` using Zoho's HMAC-SHA256 Base64 algorithm (`sortedQueryKV + rawBody`) with `crypto.timingSafeEqual`.
- Fails closed with HTTP `503` if `ZOHO_BOOKS_WEBHOOK_SECRET` is unset and HTTP `401` on invalid/missing signatures.
- Never applies webhook payload values blindly — always fetches live Zoho Books records via API first.

## 6. Rate Limits, Quota Circuit Breaker, Log Retention & Manual Resolution

- **API Quota Circuit Breaker (`zohoQuotaGuard.ts`):** Tracks per-provider rate-limit and daily-quota exhaustion across `CRM` and `ZOHO_BOOKS` (persisted via PostgreSQL `OutboxEvent` system records), pausing BullMQ schedulers (`milestone-invoice-scheduler`, `forward-unknown-outbox-recovery`, `books-reconciliation-scheduler`) cleanly until `resetAt` and exposing active pauses on the Dashboard Overview.
- **Inbound Rate Limiting (`rateLimit.ts`):** Express applies fixed-window rate limits (`120/min` on `/api/webhooks`, `300/min` on `/api`) in non-test environments, production CORS disables wildcard origins when `credentials: true`, and `errorHandler` rejects malformed JSON cleanly with HTTP `400 INVALID_JSON_PAYLOAD`.
- **Retries & Forward `UNKNOWN` Recovery (`outboxRecoveryService.ts`):** `GET` requests allow up to 2 transient retries; BullMQ runs forward `UNKNOWN` Outbox recovery every `120s` (via `GET`-first reconciliation, never repeating uncertain `POST`s) and webhook retries up to `maxAttempts = 5`.
- **API Log Retention (`pruneExpiredApiLogs`):** Worker automatically prunes `ApiLog` rows older than `API_LOG_RETENTION_DAYS` (`90` days default) during scheduled maintenance passes.
- **No Guessing on Ambiguity or Unmapped SKUs:** Multiple customer name candidates set `CustomerMatchStatus.AMBIGUOUS` with `CustomerMatchCandidate` rows requiring manual resolution; unmapped or inactive CRM products fail fast with `BLOCKED_UNMAPPED_ITEM`. Reopened or amount-changed Deals enter `ON_HOLD` pending authorized `/api/finance/deals/:crmDealId/resolve-hold`.
- **Strict Ownership Boundaries:** Integration writes **only** Zoho Books entities (during authorized sync) and **only** CRM integration-owned Deal custom fields — never CRM-owned sales fields or tax registration attributes.
