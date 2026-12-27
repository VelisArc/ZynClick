#!/bin/bash
set -euo pipefail

export POSTGRES_PORT="${POSTGRES_PORT:-5432}"
export REDIS_PORT="${REDIS_PORT:-6379}"
export POSTGRES_USER="${POSTGRES_USER:-${DB_USER:-zynclick}}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-${DB_PASSWORD:-change-this-password}}"
export POSTGRES_DB="${POSTGRES_DB:-${DB_NAME:-zynclick}}"
export DB_HOST="${DB_HOST:-127.0.0.1}"
export DB_PORT="${DB_PORT:-$POSTGRES_PORT}"
export DB_USER="${DB_USER:-$POSTGRES_USER}"
export DB_PASSWORD="${DB_PASSWORD:-$POSTGRES_PASSWORD}"
export DB_NAME="${DB_NAME:-$POSTGRES_DB}"
export POSTGRES_DATA_DIR="${POSTGRES_DATA_DIR:-/srv/persist/postgresql/data}"
export REDIS_DATA_DIR="${REDIS_DATA_DIR:-/srv/persist/redis}"
export UPLOAD_DIR="${UPLOAD_DIR:-/srv/persist/uploads}"
export DATABASE_URL="${DATABASE_URL:-postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${DB_PORT}/${DB_NAME}?schema=public}"
export DATABASE_URL_FALLBACK="${DATABASE_URL_FALLBACK:-}"
export DATABASE_URL_EXTERNAL="${DATABASE_URL_EXTERNAL:-}"
export DATABASE_URL_ALTERNATES="${DATABASE_URL_ALTERNATES:-}"
export REDIS_URL="${REDIS_URL:-redis://127.0.0.1:${REDIS_PORT}}"
export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-3000}"
export APP_BASE_URL="${APP_BASE_URL:-http://localhost:${HTTP_PORT:-8080}}"
export TLS_CERT_DIR="${TLS_CERT_DIR:-/etc/nginx/certs}"
export TLS_PRIMARY_DOMAIN="${TLS_PRIMARY_DOMAIN:-zynclick.online}"
export TLS_ALT_DOMAIN="${TLS_ALT_DOMAIN:-www.zynclick.online}"
export TLS_CERT_PATH="${TLS_CERT_PATH:-$TLS_CERT_DIR/$TLS_PRIMARY_DOMAIN.crt}"
export TLS_KEY_PATH="${TLS_KEY_PATH:-$TLS_CERT_DIR/$TLS_PRIMARY_DOMAIN.key}"
export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-$TLS_CERT_PATH}"
export FRONTEND_API_BASE_URL="${FRONTEND_API_BASE_URL:-}"
export FRONTEND_API_FALLBACK_URLS="${FRONTEND_API_FALLBACK_URLS:-}"
export PUBLIC_API_URL="${PUBLIC_API_URL:-}"
export PUBLIC_API_FALLBACK_URLS="${PUBLIC_API_FALLBACK_URLS:-}"

PG_BIN_DIR="${PG_BIN_DIR:-$(pg_config --bindir)}"
export PG_BIN_DIR

mkdir -p \
    "$POSTGRES_DATA_DIR" \
    "$REDIS_DATA_DIR" \
    "$UPLOAD_DIR" \
    "$TLS_CERT_DIR" \
    /var/run/postgresql \
    /var/log/supervisor

chown -R postgres:postgres "$(dirname "$POSTGRES_DATA_DIR")" /var/run/postgresql
chown -R redis:redis "$REDIS_DATA_DIR"
chown -R www-data:www-data /usr/share/nginx/html "$UPLOAD_DIR"

if [ ! -s "$TLS_CERT_PATH" ] || [ ! -s "$TLS_KEY_PATH" ]; then
    openssl req -x509 -nodes -newkey rsa:2048 -sha256 \
        -days 825 \
        -keyout "$TLS_KEY_PATH" \
        -out "$TLS_CERT_PATH" \
        -subj "/CN=$TLS_PRIMARY_DOMAIN" \
        -addext "subjectAltName=DNS:$TLS_PRIMARY_DOMAIN,DNS:$TLS_ALT_DOMAIN"
fi

if [ ! -s "$POSTGRES_DATA_DIR/PG_VERSION" ]; then
    su -s /bin/bash postgres -c "\"$PG_BIN_DIR/initdb\" -D \"$POSTGRES_DATA_DIR\" --auth-local=trust --auth-host=scram-sha-256"
fi

su -s /bin/bash postgres -c "\"$PG_BIN_DIR/pg_ctl\" -D \"$POSTGRES_DATA_DIR\" -o \"-c listen_addresses='127.0.0.1' -p $POSTGRES_PORT\" -w start"

psql_escape() {
    printf "%s" "$1" | sed "s/'/''/g"
}

POSTGRES_USER_ESCAPED="$(psql_escape "$POSTGRES_USER")"
POSTGRES_PASSWORD_ESCAPED="$(psql_escape "$POSTGRES_PASSWORD")"
POSTGRES_DB_ESCAPED="$(psql_escape "$POSTGRES_DB")"

if ! su -s /bin/bash postgres -c "\"$PG_BIN_DIR/psql\" -p \"$POSTGRES_PORT\" -tAc \"SELECT 1 FROM pg_roles WHERE rolname = '$POSTGRES_USER_ESCAPED'\" postgres" | grep -q 1; then
    su -s /bin/bash postgres -c "\"$PG_BIN_DIR/createuser\" -p \"$POSTGRES_PORT\" \"$POSTGRES_USER\""
fi

su -s /bin/bash postgres -c "\"$PG_BIN_DIR/psql\" -v ON_ERROR_STOP=1 -p \"$POSTGRES_PORT\" -d postgres -c \"ALTER ROLE \\\"$POSTGRES_USER\\\" WITH LOGIN PASSWORD '$POSTGRES_PASSWORD_ESCAPED';\""

if ! su -s /bin/bash postgres -c "\"$PG_BIN_DIR/psql\" -p \"$POSTGRES_PORT\" -tAc \"SELECT 1 FROM pg_database WHERE datname = '$POSTGRES_DB_ESCAPED'\" postgres" | grep -q 1; then
    su -s /bin/bash postgres -c "\"$PG_BIN_DIR/createdb\" -p \"$POSTGRES_PORT\" -O \"$POSTGRES_USER\" \"$POSTGRES_DB\""
fi

su -s /bin/bash postgres -c "\"$PG_BIN_DIR/pg_ctl\" -D \"$POSTGRES_DATA_DIR\" -m fast -w stop"

/usr/local/bin/zynclick-runtime-config.sh

unset DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME

exec /usr/bin/supervisord -c /etc/supervisor/conf.d/zynclick.conf
