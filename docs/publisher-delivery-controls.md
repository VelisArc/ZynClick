# Publisher delivery controls

Publishers can pause and resume new ad requests from their inventory table.
`PATCH /api/publishers/ad-units/:id/delivery` accepts `{"active": true}` or
`{"active": false}`. Changes preserve the ad unit and integration code.

Publisher pauses are independent of administrator suspension. Resuming requires
an active, non-archived unit on an approved, non-archived website and an
unexpired delivery window. Previously issued impressions may still be recorded.

Deploy the database change before the application. D1 deployments apply
`deploy/d1/migrations/0005_publisher_pause.sql` through the migration runner.
For PostgreSQL, apply `apps/api/prisma/publisher_pause_upgrade.sql` using the
normal database deployment process, then regenerate the Prisma client.
