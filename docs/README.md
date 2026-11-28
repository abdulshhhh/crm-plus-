# Documentation Index

See the root [README.md](../README.md) for full setup, local execution, demo walkthrough, and deployment instructions.

## Core Architecture & Design Deliverables

- [architecture.md](architecture.md) — System architecture & Mermaid component diagram
- [sequence-diagrams.md](sequence-diagrams.md) — Mermaid sequence diagrams for forward sync, scheduling, payments, webhooks, reconciliation, and uncertain timeouts
- [field-mapping.md](field-mapping.md) — CRM ↔ PostgreSQL ↔ Zoho Books field mapping & ownership boundaries
- [milestone-scheduling.md](milestone-scheduling.md) — Go-live and 90-day milestone scheduling & BullMQ recovery
- [security-and-reliability.md](security-and-reliability.md) — OAuth AES-256-GCM encryption, redaction, idempotency, advisory locks, webhook HMAC verification
- [books-webhooks-and-reconciliation.md](books-webhooks-and-reconciliation.md) — Zoho Books webhook setup & reconciliation behavior
- [assignment-scenario-answers.md](assignment-scenario-answers.md) — Detailed implementation answers to all 7 edge-case assignment questions
- [scenario-verification-matrix.md](scenario-verification-matrix.md) — 20-scenario verification matrix & live/simulated status
- [api-efficiency-report.md](api-efficiency-report.md) — Measured `ApiLog` efficiency breakdown and call-reduction safeguards
- [demo-walkthrough.md](demo-walkthrough.md) — Production callback URLs, reviewer access guide, walkthrough script, and 3–5 min video plan
- [zero-cost-deployment.md](zero-cost-deployment.md) — ₹0 Vercel + Render + Neon fallback deployment blueprint & tradeoffs

## Historical Task Verification Logs

- [zoho-discovery.md](zoho-discovery.md)
- [first-deal-assessment.md](first-deal-assessment.md)
- [demo-seed-plan.md](demo-seed-plan.md)
- [demo-crm-verification.md](demo-crm-verification.md)
- [demo-customer-sync.md](demo-customer-sync.md)
- [demo-sales-order.md](demo-sales-order.md)
- [demo-sales-order-simulated-vat-review.md](demo-sales-order-simulated-vat-review.md)
