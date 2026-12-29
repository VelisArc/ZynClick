# ZynClick on AWS Amplify

The original ZynClick HTML/CSS dashboard is served by a Next.js hosting wrapper. Amplify hosts the UI and proxies same-origin API requests to a separately hosted Fastify service. PostgreSQL, Redis, uploads and background work run on the backend host. Amplify supplies an HTTPS URL without a purchased domain.

## Backend on EC2

This setup runs a single-host backend with persistent Docker volumes. It incurs EC2, storage and public IPv4 charges. Configure backups and monitoring before using real customer data. For production scale, use managed databases, private networking and a managed TLS endpoint.

1. Launch an Ubuntu EC2 instance with Docker Engine and the Docker Compose plugin installed. Enable public DNS in the VPC and note the instance's public DNS hostname. Use an Elastic IP if you need a stable address. Allow inbound TCP 80 and 443 for Caddy certificate issuance and HTTPS. Restrict SSH to your IP. Do not expose PostgreSQL, Redis or port 3000.
2. Clone this repository on the instance and check out `main`. The generated EC2 public DNS hostname can be used for backend TLS without owning a domain. It must resolve to the instance and the certificate must be issued successfully by the public CA.
3. Create the Amplify app as described below to obtain its branch URL. The first build can be retried after the backend URL is configured.
4. From the repository root run, replacing the two example values with the actual host and branch URL.

   ```sh
   sh deploy/amplify/bootstrap.sh ec2-203-0-113-10.compute.amazonaws.com https://main.EXAMPLE.amplifyapp.com
   docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml build api
   docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml run --rm init
   docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml up -d
   docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml ps
   ```

   The bootstrap script creates private random secrets in the ignored `deploy/amplify/.env`. Keep a secure backup. The `init` command is for the initial empty database. Review schema changes and back up the database before subsequent changes. No data-loss override is enabled.
5. Check `https://YOUR_EC2_PUBLIC_DNS/health`. If TLS is not ready, inspect the Caddy logs and verify public DNS and ports 80/443. The stack exposes HTTPS through Caddy. Do not send credentials over plain HTTP.

## Subsequent backend releases

On the existing EC2 backend host, update the clean `main` checkout with
`git pull --ff-only`, then run `sh deploy/amplify/deploy.sh` from the repository root.
The script requires Docker Compose and `flock`. It verifies the checkout against
remote `main`, builds the API image, checks the database schema for drift and
backs up PostgreSQL before replacing the API container. It waits for readiness and
restores the previous image if the new container fails to become healthy.

Schema drift stops the release. Apply reviewed migrations separately after taking
and validating a backup. The script retains database backups and rollback images.
Set `ZYNCLICK_BACKUP_DIR` to a private durable location if the default
`$HOME/zynclick-backups` is unsuitable. Back up the upload volume separately and
copy backups off the host according to your retention policy. The script does not
deploy the Amplify frontend, which follows its configured branch independently.
After deployment, check `https://YOUR_EC2_PUBLIC_DNS/health`. If TLS is not ready, inspect the Caddy logs and verify public DNS and ports 80/443. The stack exposes HTTPS through Caddy. Do not send credentials over plain HTTP.

## Amplify Hosting

1. In AWS Amplify Hosting choose GitHub, repository `VelisArc/ZynClick`, branch `main`. Select **My app is a monorepo** and set the app root to `apps/web`. The checked-in `amplify.yml` supplies the build settings and `.next` output directory. Use the Next.js Hosting compute provider.
2. Set `AMPLIFY_MONOREPO_APP_ROOT=apps/web` and `API_UPSTREAM_URL=https://YOUR_EC2_PUBLIC_DNS` in environment variables. This URL must be publicly reachable with a trusted certificate. No database passwords or JWT secrets belong in Amplify variables.
3. Leave Amplify's database/authentication add-on off for this setup. The existing Fastify authentication and PostgreSQL database are used. Permit Amplify's hosting compute service role for logs if prompted.
4. Save and deploy or redeploy. Open the generated HTTPS branch URL and test signup, login, dashboard and logout. Ensure `FRONTEND_URL` in the backend's private `.env` exactly matches the generated branch URL, then recreate the API container if it changed.

The browser talks to `/api/*` on the Amplify origin. The server forwards requests and session cookies to the backend. The default Amplify URL provides HTTPS. Uploads and large API responses can encounter hosting payload limits; for large media use a dedicated object-storage upload flow before production use. Payment and Firebase integrations require separate configuration. The AI engine is optional for the local optimizer path. Enable the private Compose `ai` profile with `AI_ENGINE_URL=http://ai:8100` and a shared `AI_INTERNAL_API_KEY` in the backend environment. Start it with `docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml --profile ai up -d --build ai`. Subsequent releases include an already running AI service.

## Troubleshooting

- A build error mentioning `API_UPSTREAM_URL` means the environment variable is missing or is not HTTPS.
- A 502 or 503 on `/health` or `/api/*` means the backend URL, TLS certificate or service is unavailable.
- A CORS error means the backend's `FRONTEND_URL` needs to match the Amplify URL exactly.
- Inspect logs with `docker compose --env-file deploy/amplify/.env -f deploy/amplify/docker-compose.backend.yml logs --tail=100 api caddy` from the repository root.

## Production backend workflow

The manually dispatched **Release production backend** workflow releases the
selected main revision to the existing Amplify backend host. Configure the
GitHub `production` environment with variables `PRODUCTION_SSH_HOST`,
`PRODUCTION_SSH_USER`, and `PRODUCTION_REPO_DIR`. Set environment secrets
`PRODUCTION_SSH_PRIVATE_KEY` and `PRODUCTION_SSH_KNOWN_HOSTS`. Pin the host key
from a trusted, independently verified source. The key must permit noninteractive
SSH to the deployment user.

Set the environment variable PRODUCTION_API_URL to the public HTTPS backend base URL. The final workflow step checks health, readiness, and the deployed revision. A failed public check requires investigation; it does not automatically roll back a locally healthy deployment.

The host must already have the documented backend bootstrap, a clean main
checkout, Docker Compose, flock, the private backend environment file, and a
running API. Dispatch on main. The workflow checks the host revision and invokes
the existing backup, schema-drift, readiness, and rollback procedure. If main
moves before the host fetch, dispatch again. The workflow does not provision
hosts, run schema migrations, or deploy Amplify Hosting. The workflow verifies the public backend after release. The backend script also rolls out an already running AI service. Verify the frontend independently.

### Configure the release environment from an operator workstation

The setup helper uses an existing deployment key and an independently verified
known_hosts file. It validates local inputs first. With `--apply` it checks GitHub
access and performs a read-only SSH preflight against the running backend before
setting the production environment variables and secrets. It requires Bash,
OpenSSH and an authenticated GitHub CLI account permitted to administer the
repository environment.

```sh
bash deploy/amplify/configure-github-release.sh VelisArc/ZynClick \
  https://api.example.com backend.example.com deploy /srv/zynclick \
  /secure/path/deploy-key /secure/path/verified-known-hosts
```

After checking the inputs, repeat the command with `--apply` immediately after
the script name. This updates existing production environment values. Keep the
key and known_hosts file outside the repository. Verify the host fingerprint
through a trusted independent channel before running the helper. If an update
fails partway through, correct the failure and rerun it. Dispatch the release
workflow on main after configuration succeeds. The helper does not provision
a host or change the backend environment.

### Initial administrator

For a new installation, set ADMIN_EMAIL, ADMIN_PASSWORD and optionally ADMIN_NAME
in the private backend .env before starting the API. Use a password of at least
12 characters and at most 72 UTF-8 bytes. Startup creates the administrator if
the email is unused. An existing active administrator is preserved without a
password reset. An existing non-admin or inactive account requires explicit
administrative resolution. Remove the bootstrap password and email from .env
after successful creation and recreate the API container to remove them from
its environment. Keep the account credentials in your secret manager.

The optional ADMIN_BOOTSTRAP_KEY enables the first-admin API endpoint.
It accepts only an unused email before any administrator exists and returns
a recovery key once. Remove the key from the private environment after use.
Existing accounts cannot be promoted through this endpoint.

### Production frontend release

The manually dispatched **Release production frontend** workflow starts an
Amplify Hosting release for the connected `main` branch and checks its
reported commit, public page and backend health proxy. Deploy the backend
first when both components change.

Configure the GitHub `production` environment variables
`PRODUCTION_AWS_REGION`, `PRODUCTION_AWS_ROLE_ARN`,
`PRODUCTION_AMPLIFY_APP_ID` and `PRODUCTION_FRONTEND_URL`. The role must trust
GitHub's OIDC provider for this repository and production environment, with
`sts:AssumeRoleWithWebIdentity` and audience `sts.amazonaws.com`. Scope its
permissions to the intended Amplify app and branch for GetApp, GetBranch,
StartJob and GetJob. The frontend URL must match the default Amplify main branch HTTPS URL. The Amplify app must be connected to this repository.
The workflow requires AWS CLI, jq and curl on the runner. Review existing
Amplify automatic builds before dispatching to avoid duplicate releases.
