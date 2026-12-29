# Campaign frequency limits

Use Delivery insights or the authenticated
`GET /api/campaigns/:id/frequency-policy` and
`PUT /api/campaigns/:id/frequency-policy` endpoints. The PUT body contains
`policy` with `limit` (1–1000), `windowSeconds` (60–2592000), `identity`
(`VISITOR` or `NETWORK`) and `scope` (`CAMPAIGN` or `AD_UNIT`). Set
`policy` to null to remove the limit.

The limit counts serve permits in a fixed window beginning with the first
permit. It counts selected ads, including ads that are never viewed. Campaign
scope shares a counter across ad units. Ad-unit scope keeps separate counters.
Changing the window, identity or scope starts a separate counter. Changing the
limit retains the existing counter. Creative variants inherit the policy.

Configured campaigns require a boolean consent assertion and the selected
identifier. The publisher must obtain valid consent before sending identifiers.
Identifiers are hashed in Redis keys and expire with the window. Missing
consent, a missing identifier, invalid stored policy or an unavailable shared
Redis counter prevents serving the configured campaign. Other delivery limits
still apply. Redis must be shared by all serving replicas.

Apply D1 migration `0010_campaign_frequency_policy.sql` or PostgreSQL migration
`deploy/postgres/0008_campaign_frequency_policy.sql` before deploying the
application. Size Redis for the number of distinct identifiers and configured
window lengths. Verify the publisher consent integration and Redis availability
before enabling limits in production.
