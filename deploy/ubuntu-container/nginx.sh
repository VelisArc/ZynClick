#!/bin/bash
set -euo pipefail

TLS_CERT_DIR="${TLS_CERT_DIR:-/etc/nginx/certs}"
TLS_PRIMARY_DOMAIN="${TLS_PRIMARY_DOMAIN:-zynclick.online}"
TLS_ALT_DOMAIN="${TLS_ALT_DOMAIN:-www.zynclick.online}"
TLS_CERT_PATH="${TLS_CERT_PATH:-$TLS_CERT_DIR/$TLS_PRIMARY_DOMAIN.crt}"
TLS_KEY_PATH="${TLS_KEY_PATH:-$TLS_CERT_DIR/$TLS_PRIMARY_DOMAIN.key}"

mkdir -p "$TLS_CERT_DIR"

if [ ! -s "$TLS_CERT_PATH" ] || [ ! -s "$TLS_KEY_PATH" ]; then
    openssl req -x509 -nodes -newkey rsa:2048 -sha256 \
        -days 825 \
        -keyout "$TLS_KEY_PATH" \
        -out "$TLS_CERT_PATH" \
        -subj "/CN=$TLS_PRIMARY_DOMAIN" \
        -addext "subjectAltName=DNS:$TLS_PRIMARY_DOMAIN,DNS:$TLS_ALT_DOMAIN"
fi

exec nginx -g "daemon off;"
