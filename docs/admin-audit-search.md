# Admin audit search

The Admin Dashboard includes an Audit log search panel. It supports exact action,
entity type and actor ID filters, plus inclusive UTC time bounds. Local date inputs
are converted to UTC before sending the request.

`GET /api/admin/audit-logs` requires an administrator session. Optional query
parameters are `action`, `entityType`, `actorId`, `from`, `to`, `limit` (1–100)
and `cursor`. Dates use ISO UTC timestamps. The response contains `rows`, `until`
and `next_cursor`. Pass the cursor with the same filters to continue the search.
Results are ordered by creation time and ID, newest first. The cursor fixes the
upper time bound for subsequent pages. IP addresses, user agents and metadata
are intentionally excluded from this view.
