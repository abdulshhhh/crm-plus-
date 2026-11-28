# AWS EC2 Deployment Notes

This folder stores container definitions and deployment references for running the platform on AWS EC2 using Docker and Docker Compose.

## Planned Single-Node Topology

- **Reverse Proxy:** Nginx (serving built `frontend/` assets and proxying `/api` and `/health` to the backend container)
- **API Process:** `backend/dist/server.js`
- **Worker Process (Future):** Separate container running the BullMQ worker entry point from the same backend image
- **Data Stores:** Managed RDS PostgreSQL + ElastiCache Redis (or containerized PostgreSQL/Redis for staging)

## Environment Management

- Provision secrets via EC2 environment injection or AWS Systems Manager Parameter Store.
- Never commit `.env` files to source control.
