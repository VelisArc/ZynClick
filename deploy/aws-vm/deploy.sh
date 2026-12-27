#!/usr/bin/env sh
set -eu

if [ ! -f ".env.aws" ]; then
    echo ".env.aws not found."
    echo "Create it first: cp .env.aws.example .env.aws"
    exit 1
fi

read_env_value() {
    key="$1"
    awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' .env.aws
}

require_env_key() {
    key="$1"
    value="$(read_env_value "$key" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//')"
    if [ -z "$value" ]; then
        echo "Missing required key in .env.aws: $key"
        exit 1
    fi
    if [ "$value" = "replace-with-strong-jwt-secret" ] || \
       [ "$value" = "replace-with-strong-recovery-secret" ] || \
       [ "$value" = "replace-with-strong-db-password" ]; then
        echo "Replace placeholder value for key in .env.aws: $key"
        exit 1
    fi
}

require_env_key APP_BASE_URL
require_env_key PUBLIC_SITE_URL
require_env_key PUBLIC_API_URL
require_env_key LETSENCRYPT_EMAIL
require_env_key CORS_ORIGINS
require_env_key JWT_SECRET
require_env_key RECOVERY_API_KEY_SECRET
require_env_key DB_PASSWORD

trim_value() {
    printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//'
}

extract_host_from_url() {
    printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://##; s#/.*$##'
}

get_public_ip() {
    for url in \
        "https://api.ipify.org" \
        "https://checkip.amazonaws.com" \
        "https://ifconfig.me/ip"
    do
        ip="$(curl -fsS "$url" 2>/dev/null | tr -d '\r\n' || true)"
        if printf '%s' "$ip" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then
            printf '%s' "$ip"
            return 0
        fi
    done
    return 1
}

resolve_ipv4() {
    host="$1"
    if command -v dig >/dev/null 2>&1; then
        dig +short A "$host" | awk 'NF { print; exit }'
        return 0
    fi
    getent ahostsv4 "$host" 2>/dev/null | awk 'NF { print $1; exit }'
}

wait_for_http() {
    url="$1"
    attempts="${2:-60}"
    i=1
    while [ "$i" -le "$attempts" ]; do
        if curl -fsSI "$url" >/tmp/zynclick-public-head.txt 2>/tmp/zynclick-public-head.err; then
            return 0
        fi
        sleep 5
        i=$((i + 1))
    done
    return 1
}

site_url="$(trim_value "$(read_env_value PUBLIC_SITE_URL)")"
public_domain="$(extract_host_from_url "$site_url")"
public_ip="$(get_public_ip || true)"
dns_ip="$(resolve_ipv4 "$public_domain" || true)"

if [ -n "$public_ip" ]; then
    echo "Detected public IPv4: $public_ip"
fi

if [ -n "$dns_ip" ]; then
    echo "Current DNS A record: $public_domain -> $dns_ip"
fi

if [ -n "$public_ip" ] && [ -n "$dns_ip" ] && [ "$public_ip" != "$dns_ip" ]; then
    echo "DNS mismatch detected."
    echo "Update your A record before expecting Google/Search Console to work:"
    echo "  Host: $public_domain"
    echo "  Type: A"
    echo "  Value: $public_ip"
fi

echo "Ensuring persistent volume exists..."
docker volume inspect zynclick-ubuntu-persist >/dev/null 2>&1 || docker volume create zynclick-ubuntu-persist >/dev/null

echo "Building and starting ZynClick stack..."
DOCKER_ENV_FILE=.env.aws docker compose --env-file .env.aws -f deploy/aws-vm/docker-compose.public.yml up -d --build

echo "Service status:"
DOCKER_ENV_FILE=.env.aws docker compose --env-file .env.aws -f deploy/aws-vm/docker-compose.public.yml ps

echo "Recent app logs:"
DOCKER_ENV_FILE=.env.aws docker compose --env-file .env.aws -f deploy/aws-vm/docker-compose.public.yml logs ubuntu-app --tail=80

if command -v curl >/dev/null 2>&1; then
    echo "Waiting for internal health endpoint..."
    max_try=30
    i=1
    while [ "$i" -le "$max_try" ]; do
        if curl -fsS "http://127.0.0.1:8080/health" >/dev/null 2>&1; then
            echo "Health check passed: http://127.0.0.1:8080/health"
            break
        fi
        sleep 2
        i=$((i + 1))
    done
    if [ "$i" -gt "$max_try" ]; then
        echo "Health check failed. Recent backend logs:"
        DOCKER_ENV_FILE=.env.aws docker compose --env-file .env.aws -f deploy/aws-vm/docker-compose.public.yml logs ubuntu-app --tail=120
        exit 1
    fi
fi

echo "Waiting for public HTTPS sitemap..."
if ! wait_for_http "$site_url/sitemap.xml" 60; then
    echo "Public HTTPS check failed for: $site_url/sitemap.xml"
    echo "Recent Caddy logs:"
    DOCKER_ENV_FILE=.env.aws docker compose --env-file .env.aws -f deploy/aws-vm/docker-compose.public.yml logs caddy --tail=120
    exit 1
fi

echo "Public sitemap headers:"
cat /tmp/zynclick-public-head.txt

if ! grep -iq 'content-type: .*xml' /tmp/zynclick-public-head.txt; then
    echo "Public sitemap content type is not XML."
    exit 1
fi

echo "Next checks:"
echo "  curl -I $site_url/sitemap.xml"
echo "  curl -I $site_url/robots.txt"
