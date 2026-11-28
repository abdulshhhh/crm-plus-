# Integration Sequence Diagrams

## 1. Closed Won Deal -> Zoho Books Sales Order

```mermaid
sequenceDiagram
  autonumber
  participant CRM as Zoho CRM (UAE)
  participant SVC as salesOrderSyncService
  participant DB as PostgreSQL (Prisma)
  participant BOOKS as Zoho Books (UAE)

  SVC->>CRM: GET /crm/v7/Deals/{dealId} + /Products
  CRM-->>SVC: Deal (Closed Won), Account, Products
  SVC->>DB: Verify Customer mapped & explicit ProductMapping active
  SVC->>BOOKS: GET /settings/taxes + /taxes/preferences (verify tax mode)
  SVC->>DB: Acquire pg_advisory_xact_lock + OutboxEvent lease (IN_PROGRESS -> UNKNOWN)
  SVC->>BOOKS: POST /books/v3/salesorders (reference_number=crmDealId, retryTransient=false)
  BOOKS-->>SVC: 201 Created (salesorder_id)
  SVC->>BOOKS: GET /books/v3/salesorders/{id} (authoritative read-back)
  SVC->>DB: Persist SalesOrder, 50/30/20 Milestones & Scheduled OutboxEvents
  SVC->>DB: Mark OutboxEvent COMPLETED & release lease
  SVC->>CRM: PUT /crm/v7/Deals/{id} (Integration_Status, Zoho_sales_order_id, Totals only)
```

## 2. Scheduled Milestone -> Zoho Books Invoice

```mermaid
sequenceDiagram
  autonumber
  participant REDIS as BullMQ / worker.ts
  participant INV as milestoneInvoiceService
  participant DB as PostgreSQL (Outbox & Locks)
  participant BOOKS as Zoho Books (UAE)

  REDIS->>INV: processDueScheduledInvoices() every 60s
  INV->>DB: Query OutboxEvent (ZOHO_BOOKS_MILESTONE_INVOICE_SCHEDULED, nextRetryAt <= now)
  INV->>DB: Acquire pg_advisory_xact_lock + check dueDate <= now
  INV->>BOOKS: GET /salesorders/{id} (mark open if draft)
  INV->>DB: Write-ahead OutboxEvent status UNKNOWN + persist DRAFT placeholder
  INV->>BOOKS: POST /books/v3/invoices (reference_number=dealId-MILESTONE)
  BOOKS-->>INV: 201 Created (invoice_id, invoice_number)
  INV->>BOOKS: GET /books/v3/invoices/{id} (confirm persistence)
  INV->>DB: Upsert Invoice, update Milestone (TRIGGERED/INVOICED), complete OutboxEvent
```

## 3. Payment Recording -> CRM Financial Update

```mermaid
sequenceDiagram
  autonumber
  participant OP as CLI / Payment Caller
  participant PAY as paymentSyncService
  participant DB as PostgreSQL
  participant BOOKS as Zoho Books (UAE)
  participant CRM as Zoho CRM (UAE)

  OP->>PAY: recordInvoicePayment(dealId, invoiceId, amount, dryRun=false)
  PAY->>DB: Acquire advisory lock & Outbox lease; verify balance >= amount
  PAY->>BOOKS: GET /invoices/{id} (if status=draft -> POST /invoices/{id}/status/sent)
  PAY->>DB: Persist write-ahead UNKNOWN state
  PAY->>BOOKS: POST /books/v3/customerpayments
  BOOKS-->>PAY: 201 Created (payment_id)
  PAY->>BOOKS: GET /customerpayments/{payment_id} (confirm)
  PAY->>DB: Persist Payment + PaymentAllocation; update Invoice balance & Milestone status
  PAY->>DB: Recompute DealFinancialMetrics (Prisma.Decimal)
  PAY->>CRM: PUT /crm/v7/Deals/{id} (Total_Collected, Unpaid_Invoiced_Amount, Collected_Percentage)
```

## 4. Zoho Books Webhook -> Reverse Sync

```mermaid
sequenceDiagram
  autonumber
  participant BOOKS as Zoho Books Webhook
  participant API as /api/webhooks/zoho-books
  participant REV as reverseSyncService
  participant DB as PostgreSQL (IntegrationEvent)
  participant CRM as Zoho CRM (UAE)

  BOOKS->>API: POST JSON + X-Zoho-Webhook-Signature
  API->>REV: verifyZohoBooksWebhookSignature(query + rawBody, HMAC-SHA256)
  REV->>DB: Check IntegrationEvent deduplication (externalEventId / sha256)
  alt Duplicate Event
    REV-->>API: 200 DUPLICATE_EVENT (no API calls)
  else New Event
    REV->>DB: Record PROCESSING + check remoteTimestamp staleness
    REV->>BOOKS: GET /invoices/{id} & /customerpayments/{id} (never trust webhook blindly)
    REV->>DB: Acquire Deal advisory lock; apply batch (Invoices, Payments, Allocations, Milestones)
    REV->>DB: Mark IntegrationEvent PROCESSED & compute fresh metrics
    REV->>CRM: PUT /crm/v7/Deals/{id} (integration-owned fields only)
  end
```

## 5. Reconciliation After Missed Webhook

```mermaid
sequenceDiagram
  autonumber
  participant WORKER as BullMQ Reconciliation Worker
  participant REV as reverseSyncService
  participant DB as PostgreSQL
  participant BOOKS as Zoho Books (UAE)
  participant CRM as Zoho CRM (UAE)

  WORKER->>REV: runScheduledReconciliation(dryRun=false)
  REV->>DB: Retry eligible FAILED IntegrationEvents (attempts < 5)
  REV->>DB: Load tracked Deals with Zoho Sales Orders
  loop Per Tracked Deal (under advisory lock)
    REV->>BOOKS: GET /invoices?salesorder_id=... + GET /invoices/{id}
    REV->>BOOKS: GET /customerpayments?customer_id=... + GET /customerpayments/{id}
    REV->>DB: Detect & repair missed invoices, payments, voids, 404 deletes, unallocations
    REV->>CRM: GET /Deals/{id} (check drift) -> PUT only if local changed or CRM drifted
  end
```

## 6. Failure and Recovery After Uncertain API Timeout

```mermaid
sequenceDiagram
  autonumber
  participant SVC as Sync Service
  participant DB as PostgreSQL OutboxEvent
  participant BOOKS as Zoho Books (UAE)

  SVC->>DB: Persist write-ahead outcome=UNKNOWN before POST
  SVC->>BOOKS: POST /salesorders (or /invoices or /customerpayments)
  BOOKS--xSVC: Socket Timeout / AbortError (outcome uncertain)
  Note over SVC: retryTransient is FALSE on mutating POSTs (no blind duplicate POST!)
  loop Bounded Reconciliation (delays 500ms, 1500ms, 3000ms)
    SVC->>BOOKS: GET search by deterministic reference_number / identifier
  end
  alt Remote Record Found
    SVC->>BOOKS: GET /{resource}/{id}
    SVC->>DB: Persist local mapping & mark OutboxEvent COMPLETED
  else Still Missing / Unreachable
    SVC->>DB: Retain OutboxEvent PENDING with payload.outcome=UNKNOWN
    Note over DB: Future calls reconcile ONLY and refuse a second POST until resolved
  end
```
