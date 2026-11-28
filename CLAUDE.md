# CLAUDE.md — Project Conventions & Engineering Guidelines

## Overview

Complyance Integration Platform is a CRM-to-Zoho Books integration platform structured as a clean TypeScript monorepo using a **modular monolith** architecture (with a dedicated BullMQ worker process added as integration workflows are implemented).

## Repository Layout

- `frontend/` — React + TypeScript + Vite + Tailwind CSS + shadcn/ui-compatible UI
- `backend/` — Node.js + Express + TypeScript modular monolith API & future worker entry points
- `prisma/` — Shared Prisma schema and database migrations (`prisma/schema.prisma`)
- `tests/` — Cross-cutting integration and API tests (Vitest + Supertest)
- `infrastructure/` — Dockerfiles, reverse-proxy config, and AWS EC2 deployment notes
- `docs/` — Architecture notes, ADRs, and setup documentation

## Coding & Architecture Conventions

1. **TypeScript Strictness**: All packages (`frontend`, `backend`, `tests`) use `"strict": true`. Avoid `any`; prefer explicit types and runtime validation for external inputs and environment variables.
2. **Modular Monolith**:
   - Keep domain features isolated under `backend/src/modules/<domain>/`.
   - Separate HTTP transport (`routes`, `controllers`), domain services, and persistence (`prisma`) cleanly.
   - Keep `backend/src/app.ts` (Express app factory, testable without binding a port) separate from `backend/src/server.ts` (process startup and graceful shutdown).
   - Keep background job queues and worker entry points separate from HTTP request handlers so they can run as a separate process on the same codebase.
3. **Configuration & Secrets**:
   - All runtime settings come from environment variables parsed in `backend/src/config/env.ts` (or `import.meta.env` in Vite).
   - Never hardcode credentials, tokens, client secrets, or API keys.
   - Never commit `.env` files; keep `.env.example` up to date with placeholder values only.
4. **Error Handling & Logging**:
   - Throw structured `AppError` instances for expected operational errors and let the centralized `errorHandler` middleware format responses consistently.
   - Use the request logging middleware for HTTP observability. Do not log secrets or authorization headers.
5. **Frontend Conventions**:
   - Use Tailwind CSS utility classes with shadcn/ui CSS variables (`src/index.css`) and the `cn()` helper (`src/lib/utils.ts`).
   - Keep API communication in dedicated client modules under `frontend/src/lib/`.
6. **Testing**:
   - API integration tests live under `tests/` and use Vitest + Supertest against the Express `app` factory.
   - Every new endpoint or module should ship with deterministic tests that do not rely on live external third-party APIs.
7. **Simplicity Guardrails**:
   - Do not introduce microservices, Kubernetes, or premature abstractions.
   - Do not add fake/stub business endpoints that pretend to connect to external services.

## Common Commands

- `npm run dev` — Start backend and frontend concurrently
- `npm run typecheck` — Type-check backend, frontend, and tests
- `npm run build` — Build backend and frontend
- `npm test` — Run Vitest test suite
- `npm run prisma:validate` — Validate `prisma/schema.prisma`
- `npm run prisma:generate` — Generate Prisma Client
- `npm run docker:up` / `npm run docker:down` — Manage local PostgreSQL and Redis
