# Publisher inventory reporting

Open Reports as a publisher to compare ad units by website and configured unit
state. The report includes impressions, clicks, CTR, publisher net earnings,
net eCPM and changes against the preceding equal-length period. Export fetches
pages into a browser-generated CSV and supports cancellation.

## API

`GET /api/publishers/inventory-report` requires a publisher session.
For a unit's daily breakdown, use
`GET /api/publishers/inventory-report/:id/daily?days=30&asOf=...`.
Daily buckets use UTC and include partial boundary dates and zero-traffic dates.

| Query | Values |
| --- | --- |
| `days` | 1–365, default 30 |
| `limit` | 1–100, default 50 |
| `websiteId` | Optional owned website ID |
| `state` | ALL, ACTIVE, PAUSED, ARCHIVED |
| `after` | Previous response's `nextCursor` |
| `asOf` | Previous response's `period.end` |
| `format` | json or csv |

CSV responses include `X-Report-As-Of` and, when more rows exist,
`X-Next-Cursor`. Reuse the same cutoff and filters for subsequent pages.
The cutoff fixes event windows. Unit configuration reflects the current state
and can change during an export. Clicks without an ad unit are excluded.

Windows are rolling periods of 24 hours per day. Net earnings sum recorded
publisher earnings from both impression and click events. A missing denominator
produces a null rate. Configuration readiness and traffic changes are
diagnostic hints and do not prove eligible demand or successful ad delivery.
The browser export is limited to 50,000 units per run.

Run `npm run test:d1:inventory` after generating both Prisma clients to
exercise owner isolation, pagination and daily totals through the local D1
HTTP adapter emulator.
