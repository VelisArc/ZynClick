#!/bin/sh
set -eu

: "${FRONTEND_API_BASE_URL:=}"
: "${FRONTEND_API_FALLBACK_URLS:=${PUBLIC_API_FALLBACK_URLS:-}}"
: "${PUBLIC_FIREBASE_API_KEY:=}"
: "${PUBLIC_FIREBASE_AUTH_DOMAIN:=}"
: "${PUBLIC_FIREBASE_PROJECT_ID:=}"
: "${PUBLIC_FIREBASE_STORAGE_BUCKET:=}"
: "${PUBLIC_FIREBASE_MESSAGING_SENDER_ID:=}"
: "${PUBLIC_FIREBASE_APP_ID:=}"
: "${PUBLIC_FIREBASE_MEASUREMENT_ID:=}"
: "${PUBLIC_SITE_URL:=${PUBLIC_BASE_URL:-}}"

if command -v envsubst >/dev/null 2>&1; then
    envsubst '${FRONTEND_API_BASE_URL} ${FRONTEND_API_FALLBACK_URLS} ${PUBLIC_FIREBASE_API_KEY} ${PUBLIC_FIREBASE_AUTH_DOMAIN} ${PUBLIC_FIREBASE_PROJECT_ID} ${PUBLIC_FIREBASE_STORAGE_BUCKET} ${PUBLIC_FIREBASE_MESSAGING_SENDER_ID} ${PUBLIC_FIREBASE_APP_ID} ${PUBLIC_FIREBASE_MEASUREMENT_ID} ${PUBLIC_SITE_URL}' \
        < /etc/nginx/templates/app-config.template.js \
        > /usr/share/nginx/html/app-config.js
    envsubst '${PUBLIC_SITE_URL}' \
        < /etc/nginx/templates/robots.template.txt \
        > /usr/share/nginx/html/robots.txt
    envsubst '${PUBLIC_SITE_URL}' \
        < /etc/nginx/templates/sitemap.template.xml \
        > /usr/share/nginx/html/sitemap.xml
fi
