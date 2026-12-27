#!/bin/bash
set -euo pipefail

REDIS_DATA_DIR="${REDIS_DATA_DIR:-/srv/persist/redis}"
REDIS_PORT="${REDIS_PORT:-6379}"

mkdir -p "$REDIS_DATA_DIR"
chown -R redis:redis "$REDIS_DATA_DIR"

exec redis-server --bind 0.0.0.0 --port "$REDIS_PORT" --appendonly yes --dir "$REDIS_DATA_DIR"
