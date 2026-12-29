# Campaign portfolio reporting

The campaign workspace provides a paginated portfolio view and a CSV export.
Advertisers can access their own campaigns. Administrators can access all
campaigns through the API. The API rejects publisher access.

## API

Send an authenticated GET to /api/analytics/portfolio.

| Parameter | Meaning |
| --- | --- |
| days | 1–365 UTC calendar days, including the current day. Defaults to 30. |
| limit | 1–100 campaigns per page. Defaults to 50. |
| after | The next_cursor from the previous response. |
| asOf | An ISO 8601 timestamp with timezone, no later than the server time. |
| status | Optional campaign status. |
| billingModel | Optional CPM or CPC filter. |
| format | json or csv. Defaults to json. |

The first response includes the reporting period. Pass its end value as
asOf on subsequent requests to keep event windows consistent. CSV responses
include X-Next-Cursor when another page is available. Keep the same filters
throughout pagination.

Period billed spend sums billed impression and click events. CTR is clicks
divided by impressions; eCPM is period billed spend per thousand impressions.
Both are zero when there are no impressions. Budget and spent are current
campaign values, including on historical reports.

The cutoff bounds event timestamps. Campaign metadata and late-arriving events
can still change between requests. This is not a transactionally consistent
financial statement. Reconcile financial totals against the payment ledger.

The browser export supports up to 100,000 campaigns per filtered export and
can be cancelled between pages. Use API pagination for larger datasets.

Advertisers can select active or paused campaigns across pages and request
bulk pause or resume. Each request handles at most 25 campaigns and reports
individual failures. Resuming requires a paused, unexpired campaign with
remaining budget. The server checks ownership and current status again when
applying each change. Review the result before retrying failed items.

Campaign insights also show recorded activity for the owning advertiser.
The history endpoint returns action, actor role and timestamp only. It
excludes network details, actor identifiers and internal audit metadata.
Audit writes are best effort, so the activity view may omit events if an
audit write failed.

Material campaign edits are checked against the campaign policy and return
the campaign to review or reject it when the automatic policy check fails.
Draft and rejected campaigns can be submitted through the campaign insights
dialog. Active and paused campaigns must satisfy the review gate before
delivery can resume.
