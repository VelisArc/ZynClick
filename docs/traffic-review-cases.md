# Traffic review cases

Open a case from the Traffic quality review panel on the admin dashboard.
Cases retain the signal window and aggregate evidence, with a versioned
history of decisions and administrator notes. Source IP addresses are never
included in case evidence.

The API uses administrator sessions.

- GET /api/admin/traffic-quality/cases accepts limit, after, status and campaignId.
- POST /api/admin/traffic-quality/cases accepts campaignId, days (1–7) and note.
- GET /api/admin/traffic-quality/cases/:id accepts limit and beforeVersion.
- PATCH /api/admin/traffic-quality/cases/:id accepts expectedVersion, note,
  an optional status and an optional refreshDays (1–7).

Notes must contain 8–2000 characters. A case can be opened when the current
window has a flagged signal. A campaign has one case. Concurrent edits return
409 when the version has changed. Refresh evidence explicitly to record a
new snapshot, including when signals are no longer flagged.

OPEN can move to IN_REVIEW or DISMISSED. IN_REVIEW can move to OPEN,
RESOLVED or DISMISSED. Terminal cases can be reopened into IN_REVIEW.
Each mutation stores its evidence and note in the same transaction as the
case update. Deleting the underlying campaign cascades to its case history.

Signals require human review. Case decisions do not block traffic, change
campaign status or alter billing. Deploy the D1 numbered migration or apply
deploy/postgres/0012_traffic_quality_cases.sql after backing up PostgreSQL.
Regenerate Prisma clients before deploying the API.
