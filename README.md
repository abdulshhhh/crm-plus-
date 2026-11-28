# Complyance Integration Platform

Foundational monorepo for the CRM-to-Zoho Books integration platform.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, shadcn/ui-compatible setup
- **Backend:** Node.js, Express, TypeScript, Prisma ORM
- **Data & Queues:** PostgreSQL, Redis, BullMQ
- **Testing:** Vitest, Supertest
- **Infrastructure:** Docker, Docker Compose (targeting AWS EC2)

## Project Structure

```text
.
├── backend/          # Express TypeScript modular monolith API
├── frontend/         # React + Vite + Tailwind + shadcn/ui starter app
├── prisma/           # Prisma schema and database migrations
├── tests/            # Vitest + Supertest integration tests
├── infrastructure/   # Dockerfiles, Nginx config, EC2 deployment notes
├── docs/             # Architecture and technical documentation
├── docker-compose.yml
├── .env.example
├── CLAUDE.md
└── package.json
```

## Getting Started Locally

### Prerequisites

- Node.js >= 20
- npm >= 10
- Docker and Docker Compose

### 1. Configure environment variables

```bash
cp .env.example .env
```

Update the placeholder values in `.env` as needed for your local setup.

### 2. Start PostgreSQL and Redis

```bash
npm run docker:up
```

(If your environment uses standalone `docker-compose`, run `docker-compose up -d`.)

Verify both services are healthy:

```bash
docker compose ps
```

### 3. Install dependencies and generate Prisma Client

```bash
npm install
npm run prisma:generate
```

### 4. Run the application

Start both frontend and backend concurrently:

```bash
npm run dev
```

Or run each service independently:

```bash
npm run dev:backend
npm run dev:frontend
```

- Frontend: `http://localhost:5173`
- Backend health check: `http://localhost:4000/health`

## Verification Commands

```bash
npm run typecheck
npm run build
npm test
npm run prisma:validate
```
