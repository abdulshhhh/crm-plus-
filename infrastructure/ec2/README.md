# AWS EC2 Deployment & Operations Guide

Single-node production deployment using Docker Compose (`docker-compose.prod.yml`), PostgreSQL 16, Redis 7, Express API, dedicated BullMQ Worker container, Nginx frontend proxy, and Caddy automatic HTTPS reverse proxy.

## 1. Current AWS Account Discovery (`820242941291` / `us-west-2`)

Verified read-only on `2026-11-28` using `arn:aws:sts::820242941291:assumed-role/WSParticipantRole/Participant`:
- **No dedicated Complyance EC2 instance is provisioned.** Only two pre-existing Workshop Studio instances exist (`i-06d218c90c5cbe2f0` `CodeEditor` behind CloudFront SG `sg-0b91ca8089ff9a166` port 80 only, and `i-0e09a4a601db4c60b` `claude-apps-gateway` behind RFC1918 SG `sg-093b608347482a716`). Neither may be repurposed or modified.
- **IAM Boundary:** `WSParticipantRole` denies `ec2:DescribeKeyPairs`, `ec2:DescribeAddresses`, `ec2:DescribeVolumes`, `route53:ListHostedZones`, `acm:ListCertificates`, `ssm:DescribeParameters`, and `secretsmanager:ListSecrets`.
- **Approval Gate:** Provisioning any new EC2 instance, Elastic IP, EBS volume, or DNS/TLS resource requires explicit user cost approval before execution.

## 2. Production Topology (`docker-compose.prod.yml`)

- `caddy` (`caddy:2.8-alpine`): Exposes `80/tcp` and `443/tcp` publicly, terminates HTTPS with Let's Encrypt via `infrastructure/docker/Caddyfile`, redirects HTTP -> HTTPS, and proxies to `frontend:80`.
- `frontend` (`infrastructure/docker/frontend.Dockerfile` + `infrastructure/docker/nginx.conf`): Serves static React build (`VITE_API_BASE_URL=/`) and reverse-proxies `/api/` and `/health` to `backend:4000`.
- `backend` (`infrastructure/docker/backend.Dockerfile`): Express REST API on internal port `4000` (`trust proxy = 1`, `NODE_ENV=production`).
- `worker` (`infrastructure/docker/backend.Dockerfile`): Separate Node container running `node backend/dist/worker.js` for milestone invoice scheduling, forward `UNKNOWN` outbox recovery, Zoho Books reconciliation, and `ApiLog` retention pruning.
- `migrate` (one-shot Prisma container): Runs `./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma` before `backend` and `worker` start.
- `postgres` (`postgres:16-alpine`) & `redis` (`redis:7-alpine`): Bound strictly to internal bridge network `internal` (zero host/public ports) with persistent volumes `postgres_data` and `redis_data` + `redis-server --appendonly yes --requirepass ...`.

## 3. Recommended Security Group & Firewall Rules

| Port | Source | Purpose |
|---|---|---|
| `22/tcp` | Operator static IP `/32` only | SSH administration |
| `80/tcp` | `0.0.0.0/0` | ACME HTTP-01 TLS challenge & redirect to HTTPS |
| `443/tcp` | `0.0.0.0/0` | Public HTTPS dashboard, OAuth callbacks, Zoho webhooks |
| `5432`, `6379`, `4000` | Closed externally | Strictly internal Docker network (`internal: true`) |

## 4. Secrets Management

1. **Preferred (AWS SSM Parameter Store):** Store each production key under `/complyance/prod/<KEY>` as `SecureString` and let `infrastructure/ec2/bootstrap.sh` pull them into `.env.prod` (`chmod 600`) via IAM instance profile.
2. **Secure Alternative (No SSM Permission):** Copy `.env.prod.example` to `/opt/complyance/.env.prod` locally, fill fresh generated production secrets (`openssl rand -hex 32` — never development keys), transfer over SSH/SCP (`scp -i <key.pem> .env.prod ubuntu@<EC2_IP>:/opt/complyance/.env.prod`), and set `chmod 600 /opt/complyance/.env.prod`.

## 5. Deployment Commands

```bash
# On target EC2 instance
git clone https://github.com/abdulshhhh/crm-plus-.git /opt/complyance
cd /opt/complyance
chmod +x infrastructure/ec2/bootstrap.sh
./infrastructure/ec2/bootstrap.sh
```

To verify worker restart persistence and container health after startup:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
docker compose -f docker-compose.prod.yml --env-file .env.prod restart worker
docker compose -f docker-compose.prod.yml --env-file .env.prod logs --tail=50 backend worker
```
