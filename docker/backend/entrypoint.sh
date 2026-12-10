#!/bin/sh
set -eu

echo "[digiq-backend] Running Alembic database migrations..."
alembic upgrade head

echo "[digiq-backend] Starting Uvicorn on 0.0.0.0:${PORT:-8080} (single worker)..."
exec uvicorn app.main:app \
  --host 0.0.0.0 \
  --port "${PORT:-8080}" \
  --workers 1 \
  --proxy-headers \
  --forwarded-allow-ips="*" \
  --log-level info
