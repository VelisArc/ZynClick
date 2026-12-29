#!/usr/bin/env sh
# Restore a release archive into a disposable, network-isolated PostgreSQL container.
set -eu
umask 077
fail() { echo "Restore drill failed: $*" >&2; exit 1; }
[ "$#" -eq 1 ] || fail 'Usage: sh deploy/amplify/restore-drill.sh BACKUP.dump'
command -v docker >/dev/null || fail 'Docker is required'
command -v sha256sum >/dev/null || fail 'sha256sum is required'
backup_dir=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd)
backup_name=$(basename -- "$1")
backup="$backup_dir/$backup_name"
[ -f "$backup" ] && [ -f "$backup.sha256" ] || fail 'Archive and SHA-256 sidecar are required'
expected=$(awk 'NR == 1 { print $1 }' "$backup.sha256")
actual=$(sha256sum "$backup" | awk '{ print $1 }')
[ "$expected" = "$actual" ] || fail 'Archive checksum does not match'
size=${ZYNCLICK_RESTORE_TMPFS_SIZE:-4g}
case "$size" in *[!0-9gGmMkK]*|"") fail 'Invalid tmpfs size' ;; esac
docker image inspect postgres:17-alpine >/dev/null 2>&1 || fail 'Pull the deployed postgres:17-alpine image first'
container=
cleanup() {
    if [ -n "$container" ]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
container=$(docker run -d --rm --pull=never --network none \
    --tmpfs "/var/lib/postgresql/data:rw,size=$size" \
    -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
ready=false
for attempt in $(seq 1 60); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=true; break; fi
    sleep 2
done
[ "$ready" = true ] || fail 'Temporary PostgreSQL did not start'
docker exec "$container" createdb -U postgres zynclick_restore
docker exec -i "$container" pg_restore --exit-on-error --no-owner --no-privileges \
    -U postgres -d zynclick_restore < "$backup"
docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d zynclick_restore <<'SQL'
DO $$
BEGIN
    IF to_regclass('public.users') IS NULL OR
       to_regclass('public.campaigns') IS NULL OR
       to_regclass('public.payment_transactions') IS NULL THEN
        RAISE EXCEPTION 'Required application tables are missing';
    END IF;
END $$;
SQL
echo 'Restore drill passed. The isolated database will be removed.'
