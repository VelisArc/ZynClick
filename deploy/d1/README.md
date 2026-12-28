# D1 migration preparation

The initial SQL in `migrations/0001_initial.sql` maps the current PostgreSQL
Prisma models to SQLite tables, foreign keys, indexes and checks. JSON and
campaign geographic targets are stored as JSON text. IDs and update timestamps
must be supplied by the application. The migration contains no production data.

Run the local schema checks with Node 22.19 or newer:

```sh
node deploy/d1/generate-schema.mjs
node --test deploy/d1/schema.test.mjs
```

The generator is intended for the initial migration only. Once a database has
been deployed, preserve applied migrations and add new numbered SQL files for
subsequent changes.

## Runtime configuration

Set `DATABASE_PROVIDER=d1`, `CLOUDFLARE_ACCOUNT_ID`,
`CLOUDFLARE_DATABASE_ID` and `CLOUDFLARE_D1_TOKEN` on Render. The token
should have D1 Edit access to the intended account. Keep it in Render secrets.
The default provider remains PostgreSQL.

The start command applies numbered D1 migrations and checks their checksums.
An existing initial schema is adopted when all expected tables are present.
Future migrations must separate statements with blank lines, including complete
trigger bodies in a single block. Add revision triggers for new application
tables. Never edit an applied migration.

The runtime uses the Prisma D1 adapter for reads. For writes and interactive
transactions it runs the callback in an isolated local SQLite database,
loads referenced tables, then submits the writes in one D1 batch guarded by
table revisions. Concurrent changes to loaded tables abort the batch. Callbacks
are never retried automatically and must not perform external side effects.
Deletes load the full relation graph. A table with more than 5,000 rows cannot
be loaded into a transaction, and a transaction is limited to 90 SQL writes.
These limits fail closed. High-volume ad traffic needs targeted atomic SQL
operations and a Worker D1 binding or proxy to avoid the Cloudflare REST API
rate limit. Test concurrent traffic before enabling production billing.

Run `npm run db:generate:d1 --workspace apps/api` and
`node --test deploy/d1/runtime.test.cjs deploy/d1/schema.test.mjs` for local
checks. The HTTP tests use a local D1-shaped mock. Verify the real D1 API and
payment provider sandbox before handling live funds. Existing PostgreSQL data
requires a separate verified export and import.
