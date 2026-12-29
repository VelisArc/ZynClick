#!/usr/bin/env sh
set -eu

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FRONTEND_ROOT="$PROJECT_ROOT/legacy-frontend"
OUT="$PROJECT_ROOT/deploy/cloudflare/dist"

echo "Cleaning output directory..."
rm -rf "$OUT"
mkdir -p "$OUT"

if [ ! -d "$FRONTEND_ROOT" ]; then
    echo "ERROR: Frontend source not found at $FRONTEND_ROOT" >&2
    exit 1
fi

echo "Copying frontend files from legacy-frontend..."

cp "$FRONTEND_ROOT"/*.html "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/*.css "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/script.js "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/app-shell-boot.js "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/workspace-boot.js "$OUT/"
cp "$FRONTEND_ROOT"/campaign-forecast.js "$OUT/"
cp "$FRONTEND_ROOT"/campaign-portfolio.js "$OUT/"
cp "$FRONTEND_ROOT"/sw.js "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/site.webmanifest "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/robots.txt "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/sitemap.xml "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/ads.txt "$OUT/" 2>/dev/null || true
cp "$FRONTEND_ROOT"/zynclick-mark.png "$OUT/" 2>/dev/null || true

if [ -d "$FRONTEND_ROOT/assets" ]; then
    cp -r "$FRONTEND_ROOT/assets" "$OUT/assets"
fi

if [ -d "$FRONTEND_ROOT/workflows" ]; then
    cp -r "$FRONTEND_ROOT/workflows" "$OUT/workflows"
fi

mkdir -p "$OUT/uploads"

# ── Generate runtime config from templates ──
: "${PUBLIC_API_URL:=https://api.yourdomain.com}"
: "${PUBLIC_SITE_URL:=https://yourdomain.com}"
: "${API_FALLBACK_URLS:=}"
: "${PUBLIC_FIREBASE_API_KEY:=}"
: "${PUBLIC_FIREBASE_AUTH_DOMAIN:=}"
: "${PUBLIC_FIREBASE_PROJECT_ID:=}"
: "${PUBLIC_FIREBASE_STORAGE_BUCKET:=}"
: "${PUBLIC_FIREBASE_MESSAGING_SENDER_ID:=}"
: "${PUBLIC_FIREBASE_APP_ID:=}"
: "${PUBLIC_FIREBASE_MEASUREMENT_ID:=}"

if command -v envsubst >/dev/null 2>&1; then
    echo "Generating app-config.js from template..."
    envsubst '${PUBLIC_API_URL} ${API_FALLBACK_URLS} ${PUBLIC_SITE_URL} ${PUBLIC_FIREBASE_API_KEY} ${PUBLIC_FIREBASE_AUTH_DOMAIN} ${PUBLIC_FIREBASE_PROJECT_ID} ${PUBLIC_FIREBASE_STORAGE_BUCKET} ${PUBLIC_FIREBASE_MESSAGING_SENDER_ID} ${PUBLIC_FIREBASE_APP_ID} ${PUBLIC_FIREBASE_MEASUREMENT_ID}' \
        < "$PROJECT_ROOT/deploy/cloudflare/app-config.template.js" \
        > "$OUT/app-config.js"

    echo "Generating _redirects from template..."
    envsubst '${PUBLIC_API_URL}' \
        < "$PROJECT_ROOT/deploy/cloudflare/_redirects.template" \
        > "$OUT/_redirects"
else
    echo "WARNING: envsubst not found. Using static fallback files."
    cp "$PROJECT_ROOT/deploy/cloudflare/_redirects" "$OUT/_redirects"
    cp "$PROJECT_ROOT/legacy-frontend/app-config.js" "$OUT/app-config.js"
fi

cp "$PROJECT_ROOT/deploy/cloudflare/_headers" "$OUT/_headers"

echo "Frontend build output ready at: $OUT"
echo "Total files: $(find "$OUT" -type f | wc -l)"
