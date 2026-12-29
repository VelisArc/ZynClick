# Campaign delivery schedules

Advertisers can edit weekly delivery windows at `workflows/delivery-schedule.html`.
The API supports GET, PUT and DELETE at
`/api/campaigns/:id/delivery-schedule` for the owning advertiser. PUT accepts an
IANA timezone and 1–28 windows with ISO weekdays (Monday 1 through Sunday 7)
and start/end minutes from midnight. End is exclusive. An end earlier than the
start crosses midnight. Use 0–1440 for a full day. Overlapping windows are rejected.
DELETE restores unrestricted weekly delivery while campaign start and end dates
still apply. Invalid stored schedules block delivery until repaired.

Use `POST /api/campaigns/delivery-schedule/preview` with `schedule`, optional
ISO `from`, and `days` from 1 to 14 to preview unsaved windows. The response
contains actual UTC intervals and elapsed eligible minutes. Previews describe
weekly eligibility and do not account for campaign dates, budgets or inventory.

Windows follow local wall time. Repeated daylight-saving hours are eligible
twice and skipped hours are ineligible. Schedule changes invalidate the active
campaign cache. A failed cache invalidation can delay changes until cache expiry.

Apply `deploy/postgres/campaign-delivery-schedule.sql` to PostgreSQL before
deploying the new API. D1 applies migration `0003_campaign_delivery_schedule.sql`
through the existing migration runner. Back up the database and upgrade all
serving replicas before enabling schedules.
