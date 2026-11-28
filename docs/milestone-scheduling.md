# Go-Live and 90-Day Milestone Scheduling Architecture

## 1. Schedule Calculation

Milestone schedules are computed deterministically using `calculateMilestoneSchedule` and `calculateCalendarDaysAfter` (`backend/src/modules/finance/financialCalculator.ts`):

1. **Signing (50%):** Immediately eligible when `SalesOrder` is synced (`triggerStatus = PENDING`, no scheduled wait).
2. **Go-live (30%):** Due on `Deal.goLiveDate` (`dueDaysAfterGoLive = 0`, e.g., `2026-12-15` UTC).
3. **Final (20%):** Due `goLiveDate + 90` **UTC calendar days** (`dueDaysAfterGoLive = 90`, using `Date.UTC(y, m, d + 90)` so DST transitions never shift the day; e.g., `2026-12-15 + 90 days = 2027-03-15`).
4. **Penny Reconciliation:** Any rounding remainder on 50/30/20 splits is absorbed on the final milestone so `sum(milestones) === SalesOrder.totalAmount`.

## 2. Durable PostgreSQL Scheduling (`OutboxEvent`)

Business schedules are **never** held in Node.js `setTimeout` timers:

- When `salesOrderSyncService` creates a Sales Order (or when `milestoneInvoiceService.issueMilestoneInvoice` initializes milestones), it persists durable `OutboxEvent` rows in PostgreSQL:
  - `eventType = 'ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED'`
  - `idempotencyKey = books-invoice:<orgId>:<crmDealId>:<MILESTONE_TYPE>`
  - `status = OutboxEventStatus.PENDING`
  - `nextRetryAt = milestone.dueDate`
- Early execution (manual or premature poll where `milestone.dueDate > now()` without `allowEarlyExecution`) returns `BLOCKED_NOT_DUE` without creating an invoice.

## 3. BullMQ Worker Processing & Failure Recovery

`backend/src/worker.ts` registers a recurring BullMQ scheduler (`milestone-invoice-scheduler`, polling every `60_000` ms) backed by Redis:

- On each tick, the worker calls `milestoneInvoiceService.processDueScheduledInvoices({ dryRun: false })`.
- `findDueScheduledOutboxJobs(now, limit)` queries PostgreSQL for `OutboxEvent` rows with `status = PENDING`, `eventType IN ('ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED', 'ZOHO_BOOKS_MILESTONE_INVOICE_ISSUE')`, and `(nextRetryAt IS NULL OR nextRetryAt <= now)`.

### Recovery Behavior

| Failure Scenario | How the System Recovers |
|---|---|
| **Application or worker restarts** | All schedule state lives in PostgreSQL `Milestone` & `OutboxEvent` tables; Redis `upsertJobScheduler` resumes polling every 60s and picks up any due jobs immediately. |
| **Worker downtime across a due date (missed schedule)** | Because query checks `nextRetryAt <= now()` (not exact equality), a missed Go-live or Final date is picked up on the very next poll after recovery. |
| **Crash mid-execution holding a worker lease** | `OutboxEvent` leases expire automatically after `60,000 ms` (`lockExpiresAt`), allowing another healthy worker to reclaim the lock safely. |
| **Zoho Books API outage or HTTP 504 timeout during POST** | Write-ahead `UNKNOWN` state is persisted before `POST /invoices`. On subsequent retry, the worker runs `reconcileInvoiceAfterUncertainty` (`GET` by `reference_number`) first and never sends a duplicate `POST` while the earlier outcome remains `UNKNOWN`. |
| **Scheduled vs manual CLI run** | Operators can inspect due jobs safely via `npm run invoice:process-due` (dry-run by default) or execute due jobs with `npm run invoice:process-due -- --execute`. |
