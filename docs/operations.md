# API operations

## Shared creative storage

Set `UPLOAD_S3_BUCKET` and `UPLOAD_S3_REGION` to store new uploads in a
private S3 bucket. The API continues to serve immutable `/uploads/:filename`
URLs, including byte ranges for video. Existing local files remain readable
on their original host. Leave the bucket unset for local storage.
The AWS SDK uses its standard credential chain. Prefer an instance or task role.
For S3-compatible services, set `UPLOAD_S3_ENDPOINT` and, when required,
`UPLOAD_S3_PATH_STYLE=true`. Set `UPLOAD_S3_KMS_KEY_ID` to use a KMS key.

Grant the API scoped `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject`
permissions for the configured prefix, plus `s3:ListBucket` for bucket
readiness and paginated cleanup. KMS keys also need appropriate key permissions.
Keep the bucket private. When configured, bucket reachability is included in
`/ready`. Apply lifecycle rules carefully so they cannot expire live creatives.
Reserve the configured prefix exclusively for ZynClick uploads. Cleanup may
delete unreferenced objects under that prefix after the retention window.

Back up the local uploads directory before migration. Build the API, set
`UPLOAD_DIR` to the existing directory and configure the bucket and region.
Run `node deploy/migrate-uploads-to-s3.cjs` for a dry run, then add `--apply`
to copy. In the backend container the command is
`node scripts/migrate-uploads-to-s3.cjs --apply` with the same environment.
The migration skips existing keys and never removes local files. Verify
representative image and video URLs from every API replica before retiring
local storage. Cleanup uses the same campaign and support protections for
both storage backends.

## Cashfree withdrawal recovery

Withdrawal requests reserve the wallet balance and persist the payout intent
before submitting the transfer. Clients should send an `Idempotency-Key`
containing 8–128 letters, digits, underscores or hyphens. Reuse the same key
and request details after a timeout. A new key creates a new withdrawal.
The dashboard retains the key in session storage until it receives a response.

The maintenance worker checks pending transfers after two minutes using the
original transfer ID. New durable intents can be submitted again with the
same ID if the provider reports it missing. Existing pending transfers are
queried without automatic resubmission. Provider errors leave the reservation
pending for reconciliation. Confirmed failure or reversal restores the wallet
once. Configure Cashfree credentials and the payout base URL before enabling
withdrawals. Keep Redis available for reconciliation leases.

Admins can inspect `GET /api/admin/operations/payouts` and trigger a bounded
pass with `POST /api/admin/operations/payouts/reconcile`. Investigate old
pending records against the provider dashboard before making manual adjustments.
Never create a replacement transfer with a new ID while the original is uncertain.
See [Cashfree transfer status](https://cashfreepayments-d00050e9.mintlify.dev/docs/api-reference/payouts/v2/transfers-v2/get-transfer-status-v2).

## Delivery event pipeline

Set `KAFKA_ENABLED=true` and `KAFKA_BROKERS` to enable the delivery stream.
Provision the `ad-delivery-events` topic with suitable replication and minimum
in-sync replicas before starting production. Production disables automatic topic
creation. Use `KAFKA_SSL=true` for remote brokers. Optional SASL credentials
require TLS and support `plain`, `scram-sha-256` and `scram-sha-512`.
Keep credentials in the deployment secret store.

Events are queued in Redis and published in batches with all-replica acknowledgments.
Leases recover interrupted workers, retries use exponential backoff, and exhausted
events enter a bounded dead-letter list. Delivery is at least once after successful
enqueue. Consumers must deduplicate by `event_id`. Redis failures, capacity limits,
and process termination before enqueue can still lose events. Billing remains in
PostgreSQL and does not depend on this analytics stream.

Configure Redis persistence, replication, memory headroom and a no-eviction policy
before enabling the stream. The spool contains IP addresses and user agents.
Restrict Redis access and apply the applicable data retention policy. The dead-letter
list holds up to 1,000 entries and expires seven days after its last write.
Monitor `GET /api/admin/operations/event-pipeline` with an admin token for
queue depth, leases, dead letters, connection status and per-process counters.
After resolving the cause, an admin can POST `{"limit":100}` to
`/api/admin/operations/event-pipeline/replay` to requeue up to 1,000 dead letters.
Replays preserve event IDs. Invalid entries remain in the dead-letter list.

Tune `EVENT_SPOOL_CAPACITY`, `EVENT_SPOOL_BATCH_SIZE`,
`EVENT_SPOOL_MAX_ATTEMPTS` and `EVENT_SPOOL_MAX_PENDING` to fit available
resources. Capacity and concurrency rejection counters should alert operators.
The stream is an analytics integration and does not provide a transactional
outbox for the database.

## OpenRTB bidder integration

`POST /api/rtb/bid` exposes eligible ZynClick CPM campaigns to an authenticated
publisher. Send the publisher's bearer access token. The publisher must own
each active ad unit identified by `imp[].tagid`, and `site.id` must be its
integration code. `site.page` must match `site.domain` and the verified
publisher domain. Configure `PUBLIC_API_URL` as the public HTTPS tracking origin.

Requests must explicitly accept `INR` in `cur` and provide a browser user
agent in `device.ua`. An optional valid `device.ip` is used for geolocation
and targeting. A positive floor requires `bidfloorcur: "INR"`. Up to five
impressions are accepted per request. Unsupported inventory and nonmatching
floors return no bid. Responses use CPM in INR and contain signed click and
impression tracking URLs. The offered per-impression charge is signed into the
tracking token and remains subject to the campaign's available budget at billing.

Banner requests must specify the ad unit's size. Native requests must use
Native 1.2 and declare support for event 2 with method 1. The bidder supports
title, main image and description assets. Required unsupported assets produce
no bid. Native consumers must fire the supplied viewability tracker only when
the event occurs. Banner markup requires JavaScript and Intersection Observer
to report 50% visibility for one continuous second. Integrations that block
inline scripts need a compatible rendering policy. No impression is recorded
when a bid is requested. The existing tracking endpoints enforce signed tokens
and duplicate protection.

The integration implements the above subset of
[OpenRTB 2.5](https://iabtechlab.com/wp-content/uploads/2016/07/OpenRTB-API-Specification-Version-2-5-FINAL.pdf)
and [Native 1.2](https://github.com/InteractiveAdvertisingBureau/Native-Ads/blob/main/OpenRTB-Native-Ads-Specification-Final-1.2.md).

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
on a periodic timer. The interval is
controlled by `PLATFORM_MAINTENANCE_MIN_INTERVAL_MS` (10000–3600000,
default 60000). Independent jobs finish even if another job fails. Inspect
each `maintenance` job's `last_outcome` and API logs for errors.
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

The optional Amplify Compose AI service runs privately under the `ai` profile. Set a shared `AI_INTERNAL_API_KEY` and `AI_ENGINE_URL=http://ai:8100` in the private backend environment, then run Compose with `--profile ai`. The engine requires authenticated access and checks Redis and the API before becoming ready. Keep the AI port private. The default deployment leaves the AI profile disabled. When releasing AI changes, rebuild and restart the AI service explicitly after the API rollout and check its health.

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

## Coordinated AI releases

On the backend host, run `sh deploy/amplify/deploy.sh --with-ai` to enable
the private AI service after configuring the shared key and
`AI_ENGINE_URL=http://ai:8100` in the private environment. Subsequent releases
automatically include a running AI service. Without a configured URL, the API
uses its local model and makes no AI HTTP requests.

The release builds both images before rollout, checks the AI credential,
backs up the database and the persistent checkpoint, and waits for service
health. Failed rollouts restore the previous images. On a first AI rollout
failure, the new AI service is stopped. Check the retained backups and logs
before retrying. Restore checkpoint backups manually when needed to avoid
overwriting newer training data.

The AI container runs as UID and GID 10001. Existing checkpoint volumes must
be writable by that identity before upgrading. The release preflight checks
this permission. The default image uses CPU PyTorch wheels. Override the
`TORCH_INDEX_URL` build argument for a GPU-compatible image when required.

## RTB credentials

In Websites, issue a server-to-server RTB credential after signing in within
the last 15 minutes. Store it in the publisher server's secret manager.
Send it as `Authorization: Bearer <credential>` to `POST /api/rtb/bid` over HTTPS.
The credential expires after 30 days and is accepted only by the bid endpoint.
The request must identify a site and ad unit owned by the credential's user.

To revoke credentials, use **Revoke all credentials and sessions** in Websites
or the sign-out-all control in Settings. This invalidates all RTB credentials
and workspace sessions for the account. Issue a replacement after signing in
again. Ordinary sign-out leaves server credentials active.

Release backups are read back with PostgreSQL archive tools before deployment. The release also checks AI archive compression when enabled and writes SHA-256 sidecars. Copy the archives and their sidecars to durable off-host storage. Validate with `sha256sum -c FILE.sha256` from the backup directory. A readable archive does not replace a periodic restore drill on an isolated database.

Run an isolated restore drill with `sh deploy/amplify/restore-drill.sh /path/to/database.dump` on a Docker host with the PostgreSQL 17 image available. It verifies the checksum, restores into a disposable network-isolated container, and checks core tables. Set `ZYNCLICK_RESTORE_TMPFS_SIZE` for larger archives. The drill requires sufficient host memory and never connects to the production database.

## Payment providers on the Compose backend

Set Razorpay key ID, key secret and webhook secret in the private backend
environment to enable deposits. For Cashfree payouts set
`CASHFREE_PAYOUT_CLIENT_ID`, `CASHFREE_PAYOUT_CLIENT_SECRET` and the HTTPS
`CASHFREE_PAYOUT_BASE_URL`. Set `CASHFREE_PAYOUT_WEBHOOK_SECRET` when the
provider uses a separate signing secret. Otherwise the client secret is used.
The optional API version and webhook clock skew can also be configured there.

The release checks provider settings inside the API image before database
backup or rollout. Leave all settings for an unused provider empty. Keep
credentials in the private environment file and restrict its permissions.
Check the payment provider status in the admin workspace after deployment.

The Compose API also accepts `ADMIN_EMAIL` and `ADMIN_LOCKED_EMAILS` for
protected administrator identities. Configure `ADMIN_BOOTSTRAP_KEY` only
while the admin bootstrap endpoint is needed, then remove it and restart the
API. The Compose service does not pass `ADMIN_PASSWORD` to the API on every
restart. Upload cleanup intervals, file limits and orphan retention can be
tuned in the same private environment file.

## Publisher compliance review

Scheduled and manual scans preserve existing bans and rejections, with new unsafe content escalating a rejection to a ban. Administrators must explicitly review those states. Scan results use the website revision timestamp to reject concurrent changes.

Scheduled publisher scans use renewable Redis leases across API replicas. If Redis is unavailable, scans continue with database revision protection. A result with `coordinated: false` indicates degraded coordination, and `skipped: true` indicates another replica owns the scan.

# Campaign forecasting API

Advertisers can pause or resume up to 25 campaigns from the campaign list.
`POST /api/campaigns/bulk-status` accepts unique `ids` and a `status` of
`PAUSED` or `ACTIVE`. Each campaign is processed independently and the response
includes per-campaign results. Only active campaigns can be paused and only paused
campaigns can be resumed. Refresh and retry failed items after reviewing their messages.

The campaign portfolio export is available in the advertiser Reports workspace.
The underlying `GET /api/analytics/portfolio` endpoint accepts `days`, `limit`,
`after`, `as_of` and `format` (`json` or `csv`). For cursor pagination, reuse
the first response's `period.end` as `as_of` on subsequent requests to keep
the event window fixed. Campaign metadata reflects the time of each request.

Advertisers can request a non-mutating estimate using `POST /api/campaigns/forecast` with
`budget`, `bid`, `billingModel` (`CPM` or `CPC`), `ctrPercent` (0–100), `days`
(1–365), and optionally `dailyImpressionCap`. Monetary inputs use the account's
currency. The response reports estimated impressions, clicks, spend, remaining budget
and the limiting factor. Estimates assume continuous delivery at the supplied bid and CTR;
they do not account for inventory availability or auction competition. A zero-CTR CPC
forecast without a cap returns null delivery and spend estimates.
# Report diagnostics

Advertiser and publisher report responses include `diagnostics` alongside the existing
summary and daily rows. Diagnostics compare two equal windows of up to 14 completed
UTC days, excluding the current partial day. At least four consecutive completed
days are required. The response returns `insufficient_data` when comparison is
unavailable. The diagnostics cover the selected reporting range before browser filters.

Traffic and reported value changes require a 20% relative change and a baseline
of at least 100 impressions or INR 1 respectively. CTR comparisons require at
least 100 impressions in each window and non-overlapping 95% Wilson intervals.
The indicators are descriptive and do not establish causation. Advertiser value
represents billed spend and publisher value represents publisher revenue.
Report access remains restricted to the authenticated account.
# Distributed maintenance leases

Platform maintenance uses renewable Redis leases when `REDIS_URL` is set.
Set `MAINTENANCE_DISTRIBUTED_LEASES=true` to require coordination explicitly,
or `false` for process-local scheduling. Set `MAINTENANCE_LEASE_NAMESPACE` to
separate environments sharing Redis. All replicas of one environment must use
the same namespace and Redis instance.

When coordination is enabled and Redis is unavailable, jobs fail and retry on
their next scheduled interval. They do not fall back to local execution. The
maintenance diagnostics include the coordination mode, lease contention skips,
and failure counts. Leases are advisory and renewed while work runs. Jobs must
remain idempotent because a process pause or network failure can outlast a lease.
# PostgreSQL support and delivery schema update

For databases still on the preceding schema revision, back up and validate the
backup before applying `deploy/postgres/0003_support_and_delivery.sql`.
Run the SQL once against the intended PostgreSQL database using your normal
database administration process. Review the existing schema first if either
the column or table already exists. The migration runs in one transaction.
Afterward, run the release script's Prisma schema diff check and deploy only
when it reports no drift. D1 deployments use their separate numbered migrations.

# Campaign conversion attribution reports

Advertisers can enable or disable tracking from Delivery insights and inspect
recent conversions. The authenticated `GET /api/campaigns/:id/attribution-report`
endpoint accepts `days` from 1 to 90 and returns daily totals for completed UTC
days. Spend combines billed impressions and clicks in the same event-time
window. Conversion value is stored in INR minor units. ROAS and cost per
conversion are null when their respective denominators are zero.

Conversions are counted on receipt, so a conversion may appear in a different
window from its originating click. These ratios describe activity in the
window and do not represent click-cohort performance. Tracking must be enabled
before the originating click. Use the paginated conversions endpoint to inspect
individual records.

## Readiness and schema capabilities

`/ready` checks database connectivity and the conversion webhook and support article history triggers. Its `schema` field is `current`, `missing` or `unknown`. Missing triggers or a failed schema probe make the instance unready. Apply the corresponding migrations before rolling out the API. A healthy `/health` response alone does not establish readiness.
