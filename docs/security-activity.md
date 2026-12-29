# Account security activity

The security activity page lists curated, recorded account events. The API
`GET /api/auth/security-activity` requires authentication and accepts `limit`
(1–100) and an opaque `cursor` for older entries. Results are scoped to the
authenticated actor and omit audit metadata, IP addresses and user agents.

The history includes recorded successful sign-ins and selected security changes.
Failed sign-in attempts without an identified actor are not included. Existing
audit writes are best effort, so the history may omit events when audit storage
was unavailable. Use the admin audit tools for incident investigation.
