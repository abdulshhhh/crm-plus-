#!/usr/bin/env bash
set -euo pipefail

# Complyance EC2 Single-Node Bootstrap (Ubuntu 24.04 LTS or Amazon Linux 2023)
# Configures Docker + Compose v2, host firewall (22/80/443 only), SSM secret fetch (optional),
# Prisma production migrations, and production containers.

APP_DIR="${APP_DIR:-/opt/complyance}"
SSM_PREFIX="${SSM_PREFIX:-/complyance/prod}"
ENV_FILE="${APP_DIR}/.env.prod"

echo "[1/5] Verifying Docker & Docker Compose v2..."
if ! command -v docker >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y ca-certificates curl gnupg ufw jq awscli
    curl -fsSL https://get.docker.com | sudo sh
    sudo usermod -aG docker "${USER}" || true
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y docker docker-compose-plugin jq awscli firewalld
    sudo systemctl enable --now docker firewalld
    sudo usermod -aG docker "${USER}" || true
  else
    echo "Unsupported package manager. Install Docker and Compose v2 manually."
    exit 1
  fi
fi

echo "[2/5] Applying restrictive host firewall rules (80, 443, and SSH 22)..."
if command -v ufw >/dev/null 2>&1; then
  sudo ufw default deny incoming
  sudo ufw default allow outgoing
  sudo ufw allow 22/tcp
  sudo ufw allow 80/tcp
  sudo ufw allow 443/tcp
  sudo ufw --force enable
elif command -v firewall-cmd >/dev/null 2>&1; then
  sudo firewall-cmd --permanent --add-service=ssh
  sudo firewall-cmd --permanent --add-service=http
  sudo firewall-cmd --permanent --add-service=https
  sudo firewall-cmd --reload
fi

echo "[3/5] Loading runtime configuration..."
if [[ ! -f "${ENV_FILE}" ]]; then
  if command -v aws >/dev/null 2>&1 && aws ssm get-parameters-by-path --path "${SSM_PREFIX}" --with-decryption --recursive >/tmp/ssm_params.json 2>/dev/null; then
    echo "Populating ${ENV_FILE} from AWS SSM Parameter Store (${SSM_PREFIX})..."
    jq -r '.Parameters[] | "\(.Name | split("/") | last)=\(.Value)"' /tmp/ssm_params.json > "${ENV_FILE}"
    rm -f /tmp/ssm_params.json
    chmod 600 "${ENV_FILE}"
  else
    echo "Missing ${ENV_FILE} and AWS SSM path ${SSM_PREFIX} unavailable."
    echo "Copy .env.prod.example to ${ENV_FILE} with real secrets (chmod 600) and re-run."
    exit 1
  fi
fi

chmod 600 "${ENV_FILE}"
cd "${APP_DIR}"

echo "[4/5] Building production images and applying Prisma migrations..."
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" build
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" up -d postgres redis
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" run --rm migrate

echo "[5/5] Starting Backend API, BullMQ Worker, Frontend Nginx, and HTTPS Caddy proxy..."
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" up -d
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" ps
