#!/usr/bin/env sh
# Run on the existing backend host from a clean main checkout.
set -eu
umask 077
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"
env_file="$root/deploy/amplify/.env"
compose_file="$root/deploy/amplify/docker-compose.backend.yml"
backup_dir=${ZYNCLICK_BACKUP_DIR:-"$HOME/zynclick-backups"}
fail() { echo "Release stopped: $*" >&2; exit 1; }
compose() { docker compose --env-file "$env_file" -f "$compose_file" "$@"; }
wait_ready() {
    service=$1
    count=0
    while [ "$count" -lt 120 ]; do
        container=$(compose --profile ai ps -q "$service")
        if [ -n "$container" ]; then
            state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container")
            [ "$state" = healthy ] && return 0
        fi
        count=$((count + 1))
        sleep 3
    done
    return 1
}
command -v docker >/dev/null || fail 'Docker is required'
command -v flock >/dev/null || fail 'flock is required'
[ -f "$env_file" ] || fail 'Private backend .env is missing'
mkdir -p "$backup_dir"
exec 9>"$backup_dir/deploy.lock"
flock -n 9 || fail 'Another release is running'
[ "$(git symbolic-ref --short HEAD)" = main ] || fail 'Checkout must be on main'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'Tracked files have local changes'
git fetch origin main
revision=$(git rev-parse HEAD)
[ "$revision" = "$(git rev-parse origin/main)" ] || fail 'Update main with git pull --ff-only before deploying'
export RELEASE_REVISION="$revision"
compose config --quiet
old_container=$(compose ps -q api)
[ -n "$old_container" ] || fail 'No running API; complete the initial bootstrap first'
old_image=$(docker inspect --format '{{.Image}}' "$old_container")
old_revision=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$old_container" | sed -n 's/^RELEASE_REVISION=//p')
stamp=$(date -u +%Y%m%dT%H%M%SZ)
rollback_tag="zynclick-amplify-api:rollback-$stamp"
docker tag "$old_image" "$rollback_tag"
ai_container=$(compose --profile ai ps -q ai)
if [ -n "$ai_container" ]; then
    old_ai_image=$(docker inspect --format '{{.Image}}' "$ai_container")
    docker tag "$old_ai_image" "zynclick-amplify-ai:rollback-$stamp"
fi
compose build api
if [ -n "$ai_container" ] && ! compose --profile ai build ai; then
    docker tag "$old_image" zynclick-amplify-api:local
    docker tag "$old_ai_image" zynclick-amplify-ai:local
    fail 'AI image build failed'
fi
# Refuse schema drift. Apply reviewed migrations separately before retrying.
if ! compose run --rm --no-deps --entrypoint ./node_modules/.bin/prisma api migrate diff \
    --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code; then
    docker tag "$old_image" zynclick-amplify-api:local
    [ -z "$ai_container" ] || docker tag "$old_ai_image" zynclick-amplify-ai:local
    fail 'Schema differs or could not be checked; review migrations before rollout'
fi
backup="$backup_dir/database-$stamp-$revision.dump"
compose exec -T postgres pg_dump -U zynclick -d zynclick -Fc > "$backup.partial" || {
    docker tag "$old_image" zynclick-amplify-api:local
    [ -z "$ai_container" ] || docker tag "$old_ai_image" zynclick-amplify-ai:local
    fail 'Database backup failed; the partial backup was retained'
}
mv "$backup.partial" "$backup"
if [ -n "$ai_container" ] && docker exec "$ai_container" test -f /var/lib/zynclick/ai/deepfm.pth; then
    ai_backup="$backup_dir/deepfm-$stamp-$revision.pth"
    docker cp "$ai_container:/var/lib/zynclick/ai/deepfm.pth" "$ai_backup.partial" || {
        docker tag "$old_image" zynclick-amplify-api:local
        docker tag "$old_ai_image" zynclick-amplify-ai:local
        fail 'AI checkpoint backup failed; the partial backup was retained'
    }
    mv "$ai_backup.partial" "$ai_backup"
fi
release_ok=false
if compose up -d --no-deps api && wait_ready api; then
    if [ -z "$ai_container" ] || { compose --profile ai up -d --no-deps ai && wait_ready ai; }; then
        release_ok=true
    fi
fi
if [ "$release_ok" = true ]; then
    echo "Backend ready at $revision. Database backup: $backup"
    exit 0
fi
echo 'Release did not become healthy; restoring previous images' >&2
docker tag "$old_image" zynclick-amplify-api:local
[ -z "$ai_container" ] || docker tag "$old_ai_image" zynclick-amplify-ai:local
export RELEASE_REVISION="$old_revision"
api_restored=false
ai_restored=false
if compose up -d --no-deps api && wait_ready api; then api_restored=true; fi
if [ -z "$ai_container" ] || { compose --profile ai up -d --no-deps ai && wait_ready ai; }; then ai_restored=true; fi
if [ "$api_restored" = true ] && [ "$ai_restored" = true ]; then
    fail 'Previous services restored; inspect release logs before retrying'
fi
fail "Rollback did not become healthy; retained image $rollback_tag and backup $backup"
