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
    count=0
    while [ "$count" -lt 120 ]; do
        container=$(compose ps -q api)
        if [ -n "$container" ]; then
            state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container")
            [ "$state" = healthy ] && return 0
        fi
        count=$((count + 1))
        sleep 3
    done
    return 1
}

with_ai=false
case "${1:-}" in
    "") ;;
    --with-ai) with_ai=true ;;
    *) fail "Usage: sh deploy.sh [--with-ai]" ;;
esac
[ "$#" -le 1 ] || fail "Usage: sh deploy.sh [--with-ai]"
command -v docker >/dev/null || fail 'Docker is required'
command -v flock >/dev/null || fail 'flock is required'
command -v sha256sum >/dev/null || fail 'sha256sum is required'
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
old_ai_container=$(compose --profile ai ps -q ai)
old_ai_image=
if [ -n "$old_ai_container" ]; then
    with_ai=true
    old_ai_image=$(docker inspect --format '{{.Image}}' "$old_ai_container")
fi
if [ "$with_ai" = true ]; then
    compose --profile ai config --quiet
    compose --profile ai config | grep -Eq '^[[:space:]]+AI_ENGINE_URL: http://ai:8100/?[[:space:]]*$' ||
        fail 'Set AI_ENGINE_URL=http://ai:8100 in the private backend environment'
fi
stamp=$(date -u +%Y%m%dT%H%M%SZ)
rollback_tag="zynclick-amplify-api:rollback-$stamp"
docker tag "$old_image" "$rollback_tag"
if [ -n "$old_ai_image" ]; then
    docker tag "$old_ai_image" "zynclick-amplify-ai:rollback-$stamp"
fi
restore_tags() {
    docker tag "$old_image" zynclick-amplify-api:local
    if [ -n "$old_ai_image" ]; then
        docker tag "$old_ai_image" zynclick-amplify-ai:local
    fi
}
wait_ai() {
    count=0
    while [ "$count" -lt 120 ]; do
        container=$(compose --profile ai ps -q ai)
        if [ -n "$container" ]; then
            state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$container")
            [ "$state" = healthy ] && return 0
        fi
        count=$((count + 1))
        sleep 3
    done
    return 1
}
if ! compose build api; then
    restore_tags
    fail 'API image build failed'
fi
if [ "$with_ai" = true ]; then
    if ! compose --profile ai build ai; then
        restore_tags
        fail 'AI image build failed'
    fi
    if ! compose --profile ai run --rm --no-deps --entrypoint python ai -c 'import os; assert len(os.environ.get("AI_INTERNAL_API_KEY", "")) >= 32; assert os.access(os.path.dirname(os.environ["AI_WEIGHTS_PATH"]), os.W_OK)'; then
        restore_tags
        fail 'AI requires a shared key of at least 32 characters and a writable checkpoint volume'
    fi
fi
# Validate optional provider settings in the same environment as the API.
if ! compose run --rm --no-deps -v "$root/deploy/amplify/check-provider-config.mjs:/tmp/check-provider-config.mjs:ro" \
    --entrypoint node api /tmp/check-provider-config.mjs; then
    restore_tags
    fail 'Payment provider configuration is incomplete or invalid'
fi
# Refuse schema drift. Apply reviewed migrations separately before retrying.
if ! compose run --rm --no-deps --entrypoint ./node_modules/.bin/prisma api migrate diff \
    --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code; then
    restore_tags
    fail 'Schema differs or could not be checked; review migrations before rollout'
fi
backup="$backup_dir/database-$stamp-$revision.dump"
compose exec -T postgres pg_dump -U zynclick -d zynclick -Fc > "$backup.partial" || {
    restore_tags
    fail 'Database backup failed; the partial backup was retained'
}
if ! compose exec -T postgres pg_restore --file=/dev/null < "$backup.partial"; then
    restore_tags
    fail 'Database backup could not be read; the partial backup was retained'
fi
mv "$backup.partial" "$backup"
(cd "$backup_dir" && sha256sum "$(basename "$backup")" > "$(basename "$backup").sha256") || {
    restore_tags
    fail 'Database backup checksum failed'
}
if [ "$with_ai" = true ]; then
    weights_backup="$backup_dir/ai-weights-$stamp-$revision.tar.gz"
    if ! compose --profile ai run --rm --no-deps -T --entrypoint python ai -c \
        'import os,sys,tarfile; p=os.environ["AI_WEIGHTS_PATH"]; t=tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz"); t.add(p, arcname=os.path.basename(p)) if os.path.isfile(p) else None; t.close()' > "$weights_backup.partial"; then
        restore_tags
        fail 'AI checkpoint backup failed; the partial backup was retained'
    fi
    if ! gzip -t "$weights_backup.partial"; then
        restore_tags
        fail 'AI checkpoint archive could not be read'
    fi
    mv "$weights_backup.partial" "$weights_backup"
    (cd "$backup_dir" && sha256sum "$(basename "$weights_backup")" > "$(basename "$weights_backup").sha256") || {
        restore_tags
        fail 'AI checkpoint checksum failed'
    }
fi
api_ready=false
ai_attempted=false
if compose up -d --no-deps api && wait_ready; then
    api_ready=true
fi
if [ "$api_ready" = true ]; then
    if [ "$with_ai" = false ]; then
        echo "Backend ready at $revision. Database backup: $backup"
        exit 0
    fi
    ai_attempted=true
    if compose --profile ai up -d --no-deps ai && wait_ai; then
        echo "Backend and AI ready at $revision. Backups: $backup and $weights_backup"
        exit 0
    fi
fi
echo 'Release did not become healthy; restoring previous images' >&2
if [ "$ai_attempted" = true ]; then
    compose --profile ai stop ai || true
fi
restore_tags
export RELEASE_REVISION="$old_revision"
if compose up -d --no-deps api && wait_ready; then
    if [ "$ai_attempted" = true ] && [ -n "$old_ai_image" ]; then
        if ! compose --profile ai up -d --no-deps ai || ! wait_ai; then
            fail "AI rollback did not become healthy; retained backups in $backup_dir"
        fi
    fi
    fail 'Previous services restored; inspect release logs before retrying'
fi
fail "Rollback did not become healthy; retained image $rollback_tag and backup $backup"
