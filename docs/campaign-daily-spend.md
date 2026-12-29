# Campaign daily spend limits

Advertisers can set or remove a per-campaign INR limit in Delivery insights
or with `PUT /api/campaigns/:id/daily-spend-limit` and a body such as
`{"limit": 500}`. Use null to remove it. The corresponding GET returns the
current UTC day, billed spend and remaining limit. Limits accept two decimal
places and are independent of the campaign's lifetime funded budget.

Both billed impressions and clicks count. Charges retain six decimal places
of precision. A charge that would exceed the daily limit is rejected. The
campaign counter and lifetime spend update in the same transaction as the
billed event. Concurrent changes are guarded by a compare-and-swap on the
campaign row. Campaign variants inherit the limit.

The first charge for a UTC day initializes the counter from existing billed
events. Deploy the schema migration before the application and drain old
billing workers before starting the new version. Mixed versions can write
charges without updating the new counter. Apply D1 migration
`0013_campaign_daily_spend.sql` or PostgreSQL migration
`deploy/postgres/0011_campaign_daily_spend.sql`.

Concurrent changes trigger up to three retries for transactions known to have
rolled back. Monitor rejected billing events and database contention during
rollout. Existing replay protection still applies to impression tokens.
