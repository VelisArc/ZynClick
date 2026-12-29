#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
host="${1:?Usage: sh bootstrap.sh EC2_PUBLIC_DNS AMPLIFY_HTTPS_URL}"
frontend="${2:?Usage: sh bootstrap.sh EC2_PUBLIC_DNS AMPLIFY_HTTPS_URL}"
case "$host" in *[!a-zA-Z0-9.-]*|*..*|.*|*.) echo "Invalid DNS hostname" >&2; exit 1;; esac
case "$frontend" in https://*[!a-zA-Z0-9./:-]*|http://*) echo "Invalid HTTPS frontend URL" >&2; exit 1;; https://*) ;; *) echo "HTTPS frontend URL required" >&2; exit 1;; esac
case "$frontend" in */) frontend="${frontend%/}";; esac
if [ -e .env ]; then
    echo ".env already exists; edit it explicitly to preserve credentials." >&2
    exit 1
fi
command -v openssl >/dev/null
umask 077
{
    printf 'API_HOST=%s\nFRONTEND_URL=%s\n' "$host" "$frontend"
    printf 'DB_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 48)"
    printf 'COOKIE_SECRET=%s\n' "$(openssl rand -hex 48)"
    printf 'AI_INTERNAL_API_KEY=%s\n' "$(openssl rand -hex 48)"
    printf 'RECOVERY_API_KEY_SECRET=%s\n' "$(openssl rand -hex 48)"
} > .env
echo "Created private backend configuration in deploy/amplify/.env"
