# Architecture Overview

## High-Level Design

Complyance Integration Platform is designed as a **modular monolith** with a decoupled React frontend and a future separate BullMQ worker process running from the same backend codebase.

```
[ React + Vite Frontend ]
           |
           | HTTP / JSON (CORS)
           v
[ Express TypeScript API ]  --->  [ PostgreSQL (Prisma ORM) ]
           |
           | Enqueue Jobs (Future)
           v
     [ Redis / BullMQ ]     <---  [ Worker Process (Future) ]
```

## Components

- **Frontend (`frontend/`)**: Single-page application built with React, TypeScript, Vite, Tailwind CSS, and shadcn/ui-compatible primitives. Runs independently on port `5173` in development.
- **Backend (`backend/`)**: Express server built with TypeScript. Exposes `/health` for readiness/liveness checks, request logging, CORS configuration, and centralized error handling. Runs independently on port `4000` in development.
- **Database (`prisma/`)**: PostgreSQL managed via Prisma ORM (`prisma/schema.prisma`).
- **Queue Infrastructure (`docker-compose.yml`)**: Local PostgreSQL 16 and Redis 7 containers with health checks for reliable local development and testing.
- **Testing (`tests/`)**: Vitest + Supertest suite verifying API behavior against the Express app factory.
- **Deployment (`infrastructure/`)**: Multi-stage Dockerfiles for backend and frontend, Nginx configuration, and AWS EC2 deployment guidelines.
