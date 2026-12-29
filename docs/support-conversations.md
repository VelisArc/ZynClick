# Support conversations

Ticket owners and administrators can read and send public replies through
GET and POST /api/support/tickets/:id/messages. Reads are newest first and
accept limit (1–50) and cursor. Use next_cursor to load older messages.
POST accepts body (1–4,000 characters) and a UUID request_key. Reuse the same
key and body when retrying an uncertain submission.

An owner reply reopens a resolved ticket. An administrator reply moves an open
ticket into review. Closed tickets remain readable and reject new replies.
Replies are visible to the ticket owner and administrators. Do not put
internal notes in replies.

New replies create a best-effort activity notification. Retrying a committed
request does not create another notification. Reply submissions are limited
to 20 per account per minute, with local rate limiting during Redis outages.

## Release

For PostgreSQL, apply deploy/postgres/0001_support_messages.sql to the
existing database before starting the new application version. Run it with a
migration account and stop on errors. The SQL is additive and can be rerun.
Generate the Prisma client from apps/api/prisma/schema.prisma during build.

D1 applies 0004_support_messages.sql through the existing migration runner.
The migration adds revision triggers for the new table. D1 message writes use
one atomic batch with ownership and status checks.

Verify replies, retries, access denial, and closed-ticket behavior against
the target database before enabling the release. Local SQLite checks cover
the D1 SQL path, not the live Cloudflare API or PostgreSQL deployment.
