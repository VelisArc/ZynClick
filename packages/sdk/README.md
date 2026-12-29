# ZynClick server SDK

The SDK provides typed access to conversion attribution, campaign portfolio reports and support conversations. It uses the authenticated user's bearer access token and inherits that user's permissions. It does not create API keys or manage login sessions.

For server-to-server conversion ingestion, use an issued conversion key as the bearer credential. Conversion keys authorize `recordConversion()`, `recordConversions()` and `recordConversionBatches()`. Use a user session token for reporting, tracking settings, key management and support methods.

Build from the monorepo with `npm run build --workspace @zynclick/sdk`. Other workspaces can depend on `@zynclick/sdk`. The package requires Node.js 22.19 or newer.

```ts
import { ZynClickClient, ZynClickApiError } from '@zynclick/sdk';

const client = new ZynClickClient({
    origin: process.env.ZYNCLICK_API_ORIGIN!,
    getAccessToken: async () => sessionStore.getCurrentAccessToken(),
});

try {
    const result = await client.recordConversion({
        campaignId: 'campaign-id',
        clickId: 'click-id',
        externalId: 'order:12345',
        valueMinor: 129900,
    });
    console.log(result.created);
} catch (error) {
    if (error instanceof ZynClickApiError) {
        console.error(error.status, error.message);
    } else {
        throw error;
    }
}

for await (const campaign of client.portfolioRows({ days: 30 })) {
    console.log(campaign.id, campaign.clicks);
}
```

## Attribution

Enable tracking with `setConversionTracking(campaignId, true)`. The landing URL receives `zyn_click_id` for eligible clicks after tracking is enabled. Capture that value and submit it as `clickId` within the attribution window. Values are integer minor units of INR. Use a stable, unique `externalId` for each conversion and persist it with the order. Repeating the same input is safe. Reusing the ID with different data returns HTTP 409.

`conversions(campaignId, { limit, cursor })` returns a page and `next_cursor`. Reports use the current authenticated advertiser's scope.

For bulk ingestion, `recordConversions(items)` accepts 1–40 items and returns
one result per input in order. Status 201 means created, 200 means an identical
retry, 404 means the campaign is unavailable, 409 means the external ID was
reused with different data, and 422 means the click is ineligible. Invalid
request shapes reject the whole batch. Retry a failed request with the same
IDs and values. A batch can contain both successful and rejected items.

`recordConversionBatches(iterable)` sends chunks of up to 40 and yields
results with indices relative to the original iterable. Persist input IDs
before sending and handle non-success item statuses individually. A transport
error stops iteration after any earlier chunks have been delivered.

`conversionPerformance(campaignId, { days })` returns UTC daily and total metrics. With a session token, use `issueConversionKey(name, days)`, `listConversionKeys()` and `revokeConversionKey(id)` to manage ingestion credentials. The issued token is returned once. Store it securely before using it in a separate client. Issuance is never automatically retried.

`variantComparison(campaignId, { days })` compares the owned campaigns in a Variant Lab pack, including click conversion intervals. Results are observational because campaigns are independently served.

## Reports and support

## Webhooks

Use `webhookEndpoint()`, `configureWebhook(url, enabled)`,
`rotateWebhookSecret()`, `testWebhook()`, `webhookDeliveries()` and
`replayWebhookDelivery(id)` with a session token. Verify incoming events
with `verifyConversionWebhook(secret, rawBody, signatureHeader)` and
deduplicate the delivery ID durably. See the conversion webhook operations
guide for deployment configuration.

`portfolioRows()` automatically pages through the report and fixes the reporting cutoff across pages. The underlying campaign configuration can still change during traversal. Use `portfolio()` for explicit page control.

`supportMessages(ticketId, { limit, cursor })` returns messages newest first. For `replyToSupport(ticketId, body, requestKey)`, generate and persist a UUID for each intended reply before sending. Reuse it with the same body when recovering from a network failure.

## Campaign delivery controls

Use `campaignDailySpend(campaignId)` to read UTC daily spend and
`setCampaignDailySpendLimit(campaignId, limit)` to set a hard INR limit.
Pass null to remove the limit. Writes are not automatically retried.

Use `inventoryDomainPolicy(campaignId)` and
`setInventoryDomainPolicy(campaignId, { allow, block })` for registered-domain
targeting. Use `campaignFrequencyPolicy(campaignId)` and
`setCampaignFrequencyPolicy(campaignId, policy)` for frequency limits.
Pass null to remove a frequency limit. Configured limits require publisher
consent and a shared Redis counter. Policy updates are not automatically
retried. See the operations guides for rollout requirements.

## Ecosystem operations

In addition to attribution and webhooks, the client exposes typed helpers for:

- Campaign lifecycle and diagnostics: `campaignPacing()`, `campaignInsights()`, `forecastCampaign()`, `creativePreflight()`, `campaignHistory()`, `submitCampaignForReview()`, `bulkCampaignStatus()`
- Delivery schedules and alerts: `deliverySchedule()`, `setDeliverySchedule()`, `deleteDeliverySchedule()`, `previewDeliverySchedule()`, `previewBulkDeliverySchedule()`, `applyBulkDeliverySchedule()`, `campaignAlertRules()`, `setCampaignAlertRule()`, `campaignAlerts()`, `markCampaignAlertRead()`
- Publisher controls and reporting: `publisherInventoryReport()`, `publisherUnitTrend()`, `publisherUnitReport()`, `setAdUnitDelivery()`, `issueRtbToken()`
- Support knowledge, security, and export: `supportKnowledge()`, `supportKnowledgeArticle()`, `rateSupportKnowledge()`, `securityActivity()`, `exportAccountSection()`
- Admin operations: `maintenanceDiagnostics()`, `runMaintenanceJob()`, `searchAuditLogs()`, `trafficQualityReport()`, `supportQueueHealth()`, `payoutDiagnostics()`, `reconcilePayouts()`, `eventPipelineDiagnostics()`, `replayDeadDeliveryEvents()`

## Transport and security

Administrator sessions can use `trafficReviews()`, `trafficReview(id)`,
`openTrafficReview(campaignId, days, note)` and
`updateTrafficReview(id, { expectedVersion, status, note })`. Pass
`refreshDays` to capture a new evidence snapshot. Review writes require
explicit conflict handling and are not automatically retried.

Keep access tokens on the server and obtain them from your existing authenticated session. The token provider should return a token for the same user throughout a request and its retries. Never expose tokens in URLs or logs. The origin must use HTTPS, with HTTP allowed only for loopback development. Redirects are rejected and cookies are omitted.

Requests time out after 15 seconds per attempt by default. Idempotent operations retry transient transport failures and HTTP 429, 502, 503 or 504 up to twice. A server-requested wait over 30 seconds is surfaced to the caller. Tracking changes are not automatically retried. Supply `signal` in request options to cancel. Configure `timeoutMs`, `retries` or a custom `fetch` in the client constructor as needed.

Run focused tests with `npm run test --workspace @zynclick/sdk`.
Run the SDK against a local D1-backed API with `npm run test:sdk:integration`.
