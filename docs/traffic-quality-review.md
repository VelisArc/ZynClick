# Traffic quality review

Administrators can open Traffic quality review on the admin dashboard or call
`GET /api/admin/traffic-quality`. The endpoint accepts a rolling `days` window
from 1 to 7, a `limit` from 1 to 100, an optional `campaignId` and
`format=json|csv`. Each request calculates a fresh window ending at request time.
The CSV contains the top rows for those filters.

The report flags a source with at least five clicks in one campaign during the
window. Excess clicks count those beyond the first four for each such source.
It also flags CTR of at least 20% when a campaign has at least 100 recorded
impressions. Source addresses are grouped in the database and are never
returned. A report includes the total flagged campaign count before the limit.

These signals require review. Shared network addresses, repeat visitors,
measurement gaps and click/impression timing can all affect them. The report
does not automatically block traffic, alter billing or establish fraud.
Queries are limited to one concurrent report per API process. Monitor database
load when using the seven-day window on large deployments.

Use the [traffic review case workflow](traffic-review-cases.md) to retain
evidence and decisions for a flagged campaign.
