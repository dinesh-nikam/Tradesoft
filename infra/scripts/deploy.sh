#!/usr/bin/env bash
# TradeSoft Production Deployment Procedure (07 §7.3, PRG-24)
set -euo pipefail

RELEASE="${1:-${RELEASE:-}}"
DIGEST="${2:-${DIGEST:-}}"

if [[ -z "$RELEASE" || -z "$DIGEST" ]]; then
    echo "Usage: $0 <release-tag> <image-digest-sha256>"
    echo "Example: $0 2026.11.3 sha256:4f1c9ab..."
    exit 1
fi

COMPOSE_FILE="${COMPOSE_FILE:-infra/compose/docker-compose.prod.yml}"
LOG_DIR="${LOG_DIR:-/var/log/tradesoft}"
MIGRATOR_DATABASE_URL_FILE="${MIGRATOR_DATABASE_URL_FILE:-/run/secrets/MIGRATOR_DATABASE_URL}"

export IMAGE_DIGEST="$DIGEST"
export RELEASE="$RELEASE"

echo "=== [Step 0] Recording Intent ==="
mkdir -p "$LOG_DIR"
echo "$(date -Is) deploy $RELEASE $DIGEST by ${USER:-deploy}" >> "$LOG_DIR/deploys.log"

echo "=== [Step 1] Pre-Flight Checks ==="
# Check disk headroom
df -h / /data 2>/dev/null || df -h /
# Check current health
curl -fsS http://127.0.0.1:3000/readyz >/dev/null 2>&1 || echo "Notice: API not currently running or reachable on 3000"

echo "=== [Step 2] Executing Advisory-Locked Migrations ==="
docker compose -f "$COMPOSE_FILE" run --rm migrate

echo "=== [Step 3] Updating Background Worker ==="
# Worker is deployed before API so that newly enqueued job types can be handled
docker compose -f "$COMPOSE_FILE" up -d --no-deps worker

echo "=== [Step 4] Rolling Update API Service ==="
# Scale to 2 instances behind reverse proxy, then consolidate
docker compose -f "$COMPOSE_FILE" up -d --no-deps --scale api=2 api
sleep 5

echo "=== [Step 5] Updating Scheduler Service ==="
# Restarting scheduler re-evaluates schedules with postgres session advisory lock
docker compose -f "$COMPOSE_FILE" up -d --no-deps scheduler

echo "=== [Step 6] Post-Deploy Verification ==="
MAX_RETRIES=15
RETRY_DELAY=2
READY=0

for ((i=1; i<=MAX_RETRIES; i++)); do
    echo "Checking /readyz probe (attempt $i/$MAX_RETRIES)..."
    if curl -fsS http://127.0.0.1:3000/readyz | grep -q '"ok":true'; then
        READY=1
        echo "API reports healthy and ready."
        break
    fi
    sleep "$RETRY_DELAY"
done

if [[ "$READY" -ne 1 ]]; then
    echo "ERROR: /readyz check failed to report ready within timeout!"
    exit 1
fi

echo "Deployment of $RELEASE ($DIGEST) completed successfully."
