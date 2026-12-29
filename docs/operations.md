# API operations

`SESSION_MAX_AGE_SECONDS` limits the absolute lifetime of a signed-in session.
The default is 30 days, with accepted values from one hour through 90 days.
Refreshing a session preserves its original sign-in time. Legacy tokens use
their issue time when no sign-in time is present.

## Health and traffic

Use `GET /health` for process liveness and `GET /ready` for traffic admission.
Readiness probes the database and Redis, coalesces concurrent checks, and returns
503 when a required dependency is unavailable. Redis is optional by default.
Set `REQUIRE_REDIS_FOR_READINESS=true` where shared rate limits and caching are required.
The Amplify backend Compose configuration enables it.

Set `READINESS_TIMEOUT_MS` (250–10000, default 1500) and
`READINESS_CACHE_MS` (250–30000, default 2000) to suit the database latency.
The response includes the last maintenance outcome and omits customer data.

## Lifecycle maintenance

Deposit expiration, campaign settlement and upload cleanup run on startup,
on a periodic timer and opportunistically on API requests. The interval is
controlled by `PLATFORM_MAINTENANCE_MIN_INTERVAL_MS` (10000–3600000,
default 60000). Independent jobs finish even if another job fails. Inspect
`maintenance.failed_jobs` on the readiness response and API logs for errors.
Maintenance is coordinated within each process. Database updates must remain
idempotent across replicas. Review storage retention settings before deployment.

## AI service

Keep the AI service on a private network. Its training and maintenance routes
are intended for trusted callers. Browser access is disabled by default.
If needed, set `AI_CORS_ORIGINS` to a comma-separated list of trusted origins.
CORS does not authenticate callers.

## Release

Build the API and web workspaces using the root lockfile. Back up the database
before schema changes. In the Amplify backend deployment, check Compose service
health and the public HTTPS `/health` and `/ready` endpoints after rollout.
Retain the previous image and database backup for recovery.
For subsequent EC2 backend releases, use `sh deploy/amplify/deploy.sh` on the
updated backend checkout. See the AWS Amplify setup guide for prerequisites and
rollback behavior.

Set `RELEASE_REVISION` to the deployed Git commit. After rollout, set
`PRODUCTION_API_URL` to the public HTTPS API base and `EXPECTED_RELEASE_REVISION`
to that commit, then run `npm run verify:production`. The command checks liveness,
readiness and the reported revision with bounded retries. An omitted expected
revision checks availability only.

## Optimizer replay and financial integrity

Optimizer replay claims a signal before training and acknowledges it after the
shared model update. Expired claims are recovered after five minutes. Failed
signals are retried up to three times and then retained in a bounded dead-letter
list. Replay is at-least-once, so a crash after training can repeat an update.
The Redis scripts require a single Redis instance. Monitor pending claims and
dead-letter depth in optimizer diagnostics.

Balance integrity diagnostics verify the checksum of ledger metadata when present.
Legacy entries without a checksum remain supported. The checksum detects accidental
changes and is not a cryptographic signature. Investigate mismatches before adjusting balances.

Upload cleanup includes nested creative assets and rotates its directory scan.
Retention settings still determine when terminal and orphaned assets may be removed.

## Proxy and analytics

Set TRUST_PROXY to the trusted ingress addresses or CIDRs. The API defaults to private, loopback and link-local proxies. Daily campaign reports use UTC calendar days. Rate limiting uses bounded local counters when Redis is unavailable.
