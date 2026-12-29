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

Set `READINESS_TIMEOUT_MS` (250â€“10000, default 1500) and
`READINESS_CACHE_MS` (250â€“30000, default 2000) to suit the database latency.
The response includes the last maintenance outcome and omits customer data.

## Lifecycle maintenance

Deposit expiration, campaign settlement and upload cleanup run on startup,
on a periodic timer. The interval is
controlled by `PLATFORM_MAINTENANCE_MIN_INTERVAL_MS` (10000â€“3600000,
default 60000). Independent jobs finish even if another job fails. Inspect
each `maintenance` jobï¿½s `last_outcome` and API logs for errors.
Upload cleanup uses `UPLOAD_CLEANUP_INTERVAL_MS` (default 900000).
Maintenance is coordinated within each process. Database updates must remain
idempotent across replicas. Review storage retention settings before deployment.

For subsequent EC2 releases, use `sh deploy/amplify/deploy.sh` after updating the clean main checkout.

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

## Private AI bridge

Set the same randomly generated AI_INTERNAL_API_KEY (at least 32 characters) on the API and AI engine. Set BACKEND_BASE_URL on the AI engine to the API origin. Use TLS outside a trusted private network. The bridge returns 503 until configured and accepts only the dedicated key. Keep it out of browser configuration and logs. The Amplify Compose API accepts the optional key from its private environment file.

The bridge exposes bounded campaign and feedback reads, aggregate impression statistics, and validated optimizer event and snapshot writes. The Python client closes its connection pool on shutdown.

## Support queue

The admin support workspace shows open and overdue counts and can page through
overdue tickets. Targets measure resolution time from creation for OPEN and
IN_REVIEW tickets. Configure `SUPPORT_TARGET_LOW_MINUTES`,
`SUPPORT_TARGET_MEDIUM_MINUTES`, `SUPPORT_TARGET_HIGH_MINUTES`, and
`SUPPORT_TARGET_URGENT_MINUTES` between 5 and 43200. Defaults are 10080,
2880, 240, and 60 minutes respectively. The queue health and triage APIs
require an administrator session. Triage cursors expire after 24 hours.

The optional Amplify Compose AI service runs privately under the `ai` profile. Set a shared `AI_INTERNAL_API_KEY` and `AI_ENGINE_URL=http://ai:8100` in the private backend environment, then run Compose with `--profile ai`. The engine requires authenticated access and checks Redis and the API before becoming ready. Keep the AI port private. The default deployment leaves the AI profile disabled. The release script rebuilds and health-checks an already running AI service, backs up its checkpoint when present, and restores both previous images if rollout fails. Start the optional service explicitly for its first deployment.

The optional AI service stores DeepFM checkpoints in the `ai_weights` volume. Back up this volume with the database and use one writer per checkpoint path. For other deployments set `AI_WEIGHTS_PATH` to a writable persistent file.

Optional AI gRPC binds to loopback by default. Non-local binds require the internal key and both `AI_GRPC_TLS_CERT` and `AI_GRPC_TLS_KEY`. When the key is configured, clients must send it as `x-zynclick-internal-key` gRPC metadata.

## Campaign pacing diagnostics

Advertisers can open Pacing from the campaign table. The authenticated
`GET /api/campaigns/:id/pacing` endpoint returns an owner-scoped snapshot
of budget, schedule progress, the live auction pacing multiplier, and
applicable signals. Missing or unowned campaigns return 404.

Schedule comparisons use a linear elapsed-time baseline. Open-ended or
invalid schedules have no elapsed-time comparison. The multiplier is one
input to auction ranking and does not guarantee delivery or forecast spend.
The endpoint is read-only and does not pause or settle campaigns.

User support history uses a user-scoped cursor and returns `next_cursor` when older tickets are available. The settings workspace can load older pages. Attachment links accept HTTP and HTTPS only.

Admin support edits accept `expected_updated_at` from the last read. A conflicting update returns HTTP 409 so reviewers can reload before saving.

## Publisher ad-unit reporting

The Reports workspace provides an owner-scoped ad-unit breakdown, including
archived units. `GET /api/publishers/reports/ad-units` accepts `days` (1–365),
`limit` (1–100), and the returned `after` cursor. Pass the first response's
`end` as `as_of` on subsequent pages to retain the same UTC reporting window.
Earnings and platform fees include both impression and click transactions.
Clicks without an ad-unit association cannot be attributed to this breakdown.
