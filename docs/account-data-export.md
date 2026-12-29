# Account data export

The Settings page offers a JSON download of all available account sections or
one selected section. The browser assembles paginated responses and stops
without downloading a partial file if a request fails or the user cancels.
The browser limits a download to 50,000 records.

Authenticated clients can request
`GET /api/auth/data-export/:section?limit=100&after=CURSOR`.
Sections are `profile`, `campaigns`, `websites`, `ad_units`, `transactions`,
`payment_methods`, `support_tickets`, `support_messages`, `conversions`,
`conversion_keys`, `webhook_endpoints`, `webhook_deliveries`,
`support_article_feedback` and `activity`.
Use the returned `next_cursor` until it is null. Each query is scoped to the
authenticated account. Pages reflect current data and do not form a database
snapshot.

Exports exclude passwords, recovery keys, integration codes, provider
signatures, full payment credentials, IP addresses, webhook signing secrets,
conversion key hashes and audit metadata.
Store downloaded files securely.
