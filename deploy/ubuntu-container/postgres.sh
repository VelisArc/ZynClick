#!/bin/bash
set -euo pipefail

PG_BIN_DIR="${PG_BIN_DIR:-$(pg_config --bindir)}"
POSTGRES_DATA_DIR="${POSTGRES_DATA_DIR:-/srv/persist/postgresql/data}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"

exec su -s /bin/bash postgres -c "\"$PG_BIN_DIR/postgres\" -D \"$POSTGRES_DATA_DIR\" -c listen_addresses='0.0.0.0' -p \"$POSTGRES_PORT\""
