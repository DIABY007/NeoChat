#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$BACKEND_DIR/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "[$(date -Iseconds)] ERROR: .env introuvable ($ENV_FILE)"
  exit 1
fi

CRON_SECRET_VAL="$(grep -E '^CRON_SECRET=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- | sed 's/^"//; s/"$//')"
PORT_VAL="$(grep -E '^PORT=' "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- | sed 's/^"//; s/"$//')"
PORT_VAL="${PORT_VAL:-3001}"

if [ -z "$CRON_SECRET_VAL" ]; then
  echo "[$(date -Iseconds)] ERROR: CRON_SECRET manquant dans .env"
  exit 1
fi

echo "[$(date -Iseconds)] Lancement sync opportunités 24h..."
HTTP_RESPONSE="$(curl -sS -w "\nHTTP_STATUS:%{http_code}" --max-time 240 -X POST \
  "http://127.0.0.1:${PORT_VAL}/api/cron/sync-opportunities" \
  -H "Content-Type: application/json" \
  -H "x-cron-secret: ${CRON_SECRET_VAL}" \
  -d '{"maxPerSource": 5}')"

echo "[$(date -Iseconds)] $HTTP_RESPONSE"
