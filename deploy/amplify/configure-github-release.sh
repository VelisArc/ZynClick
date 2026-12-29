#!/usr/bin/env bash
# Configure the existing production release environment using operator-owned credentials.
set -euo pipefail
umask 077

usage() {
  echo "Usage: bash configure-github-release.sh [--apply] OWNER/REPO HTTPS_API_URL SSH_HOST SSH_USER REPO_DIR PRIVATE_KEY_FILE VERIFIED_KNOWN_HOSTS_FILE" >&2
  exit 2
}
fail() { echo "Configuration stopped: $*" >&2; exit 1; }

apply=false
if [[ ${1:-} == --apply ]]; then apply=true; shift; fi
[[ $# == 7 ]] || usage
repo=$1
api_url=$2
host=$3
user=$4
repo_dir=$5
key_file=$6
known_hosts=$7

[[ $repo =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || fail "Invalid GitHub repository."
[[ $api_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$ ]] || fail "Use a public HTTPS API base URL."
[[ $host =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || fail "Invalid SSH host."
[[ $user =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]] || fail "Invalid SSH user."
[[ $repo_dir =~ ^/[A-Za-z0-9_./-]+$ && $repo_dir != *..* ]] || fail "Invalid absolute repository directory."
[[ -f $key_file && -r $key_file && -s $key_file ]] || fail "Private key file is unavailable."
[[ -f $known_hosts && -r $known_hosts && -s $known_hosts ]] || fail "Verified known_hosts file is unavailable."
command -v ssh-keygen >/dev/null || fail "ssh-keygen is required."
ssh-keygen -y -P '' -f "$key_file" >/dev/null 2>&1 || fail "Use a valid noninteractive private key."
ssh-keygen -F "$host" -f "$known_hosts" >/dev/null 2>&1 || fail "The verified known_hosts file must contain the SSH host."

if [[ $apply != true ]]; then
  echo "Local inputs are valid. Re-run with --apply to verify the host and update the production environment."
  exit 0
fi

for tool in gh ssh; do command -v "$tool" >/dev/null || fail "$tool is required."; done
gh auth status >/dev/null 2>&1 || fail "Authenticate GitHub CLI with environment administration access."
gh api "repos/$repo/environments/production" --silent >/dev/null 2>&1 || fail "Cannot access the existing production environment."

# Check the real host before changing any GitHub settings. No remote files are modified.
ssh -F /dev/null -i "$key_file" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" \
  -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=10 "$user@$host" \
  "sh -s -- '$repo_dir'" <<'REMOTE' || fail "SSH or host preflight failed."
set -eu
cd "$1"
[ "$(git symbolic-ref --short HEAD)" = main ]
[ -z "$(git status --porcelain --untracked-files=no)" ]
[ -f deploy/amplify/.env ]
command -v flock >/dev/null
command -v sha256sum >/dev/null
docker compose version >/dev/null
docker info >/dev/null 2>&1
container=$(docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml ps -q api)
[ -n "$container" ]
REMOTE

gh variable set PRODUCTION_API_URL --env production --repo "$repo" --body "$api_url"
gh variable set PRODUCTION_SSH_HOST --env production --repo "$repo" --body "$host"
gh variable set PRODUCTION_SSH_USER --env production --repo "$repo" --body "$user"
gh variable set PRODUCTION_REPO_DIR --env production --repo "$repo" --body "$repo_dir"
gh secret set PRODUCTION_SSH_PRIVATE_KEY --env production --repo "$repo" < "$key_file"
gh secret set PRODUCTION_SSH_KNOWN_HOSTS --env production --repo "$repo" < "$known_hosts"
echo "Production release configuration updated. Dispatch Release production backend on main when ready."
