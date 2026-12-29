# API operations

## Health and traffic

Use `GET /health` for process liveness and `GET /ready` for traffic admission.
Readiness probes the database and Redis, coalesces concurrent checks, and returns
503 when a required dependency is unavailable. Redis is optional by default.
Set `REQUIRE_REDIS_FOR_READINESS=true` where shared rate limits and caching are required.
The Amplify backend Compose configuration enables it.

Set `READINESS_TIMEOUT_MS` (100–30000, default 2000) and
`READINESS_CACHE_MS` (250–30000, default 2000) to suit the database latency.
The response includes the last maintenance outcome and omits customer data.

## Lifecycle maintenance

Deposit expiration, campaign settlement and upload cleanup run on startup,
on a periodic timer. The interval is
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

## Proxy and rate limits

The API trusts loopback, link-local and private network proxies by default. Set `TRUST_PROXY` to the actual trusted proxy addresses or CIDRs for other topologies. Restrict direct API access and ensure the ingress overwrites untrusted forwarding headers.

Rate limits use atomic Redis windows when available. During a Redis outage each process uses bounded local counters. New addresses share an overflow counter at capacity.

## Analytics

Campaign daily reports use UTC calendar days, including the current day. Aggregation occurs in the database for PostgreSQL and D1. Validate reporting against the deployed database before enabling billing traffic.

## Billing integrity reviews

Administrators can inspect balances using `GET /api/admin/billing/integrity`.
Use `limit` (1–20) and the returned `next_cursor` as `after` to continue.
The page scan checks up to 5,000 entries per account. For a larger account,
use `GET /api/admin/billing/integrity/:id` for a scan of up to 20,000 entries.

Results report `matched`, `review`, `incomplete`, or
`changed_during_scan`. Only a complete, stable scan includes balance totals.
A review may indicate a balance discrepancy or invalid metadata hash. Legacy
entries without hashes are counted separately. Hashes detect inconsistent
metadata and do not authenticate records. The scan is read-only and its
before/after checks are best effort. Confirm discrepancies against a consistent
database snapshot before making any financial adjustment.
