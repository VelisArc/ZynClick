# Conversion attribution

Advertisers can opt in per campaign from the campaign workspace or with
`PATCH /api/campaigns/:id/conversion-tracking` and `{"enabled":true}`.
The setting defaults to disabled. A trusted, recorded click redirects to the
landing page with `zyn_click_id` in the query string. Existing query
parameters and fragments are preserved. Clicks recorded before the latest
opt-in are ineligible.

Capture the ID on the advertiser's landing page according to the site's
consent and retention practices. When an order or other conversion is
confirmed, send an authenticated server-side request to `POST /api/conversions`.
Create a server integration key in the campaign workspace or with
`POST /api/conversion-keys` using an authenticated advertiser session and
`{"name":"Order service","days":90}`. Store the returned token immediately.
It is shown once and can only submit conversions for the owner's campaigns.
Send it as `Authorization: Bearer <token>`. Keep it on the server.
List keys with `GET /api/conversion-keys` and revoke one with
`DELETE /api/conversion-keys/:id`. Up to 20 nonrevoked keys are allowed,
including expired keys. Create a replacement and update the integration
before revoking the old key.

```json
{
  "campaignId": "campaign-id",
  "clickId": "value-from-zyn_click_id",
  "externalId": "order-12345",
  "valueMinor": 12500
}
```

Values are nonnegative integer INR paise. The maximum is 2147483647 paise.
Use an opaque, nonpersonal external ID unique within the campaign. A new
record returns HTTP 201. An identical retry returns HTTP 200 with the
original record. Reusing an ID with a different click or value returns 409.
An unavailable or out-of-window click returns 422. The attribution window
is 30 days from the recorded click. Disabling tracking stops new records;
existing records remain available, and identical retries still work.

For bulk ingestion, send `POST /api/conversions/batch` with
`{"items":[...]}` containing 1–40 conversion inputs. The response contains
`results` in input order with an index and status for each item. Statuses
are 201 for creation, 200 for an identical retry, 404 for an unavailable
campaign, 409 for a conflicting external ID and 422 for an ineligible click.
An invalid request shape returns HTTP 400 before processing. Retry with the
same external IDs and values after a transport failure.

The campaign workspace also imports a CSV with the header
`campaignId,clickId,externalId,valueMinor`. The browser validates the file
before submitting batches. Imports can stop between batches and resume while
the page remains open. After a reload, reselecting the same file safely
replays previously recorded IDs. Rejected rows require correction before
resubmission. Download the reconciliation JSON to review every row, including
unconfirmed and pending rows. Keep the source file until the import is reconciled.

Use `GET /api/campaigns/:id/conversions?limit=50` for totals and a
newest-first page. Pass the returned `next_cursor` as `cursor` for the next
page. Only the campaign owner can access its records. Conversion reporting
does not change billing or campaign budgets.

## Deployment

Apply `deploy/postgres/0004_conversion_attribution.sql` and
`deploy/postgres/0005_conversion_keys.sql` in order to the preceding
PostgreSQL schema after backup and review. D1 deployments apply migrations
0006 and 0007 through the existing migration runner. Deploy the API and frontend
after the schema is available. Verify the opt-in, redirect, submission,
retry and report flow in staging before enabling production campaigns.
