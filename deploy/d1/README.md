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

## Runtime migration status

The API currently uses PostgreSQL Prisma. This SQL alone does not connect the
API to D1. Before production cutover, replace PostgreSQL-specific queries and
array filters, implement a D1 connection from Render, and port interactive
transactions to atomic D1 batches or guarded SQL operations. Prisma's D1 adapter
does not preserve interactive transaction guarantees.

In particular, wallet balances, campaign funding, ad billing, payment
webhooks and account deletion require concurrency and rollback tests. Do not
enable the production API against D1 until those tests pass. Existing
PostgreSQL data needs a separate verified export and import if present.
