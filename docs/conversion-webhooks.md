# Conversion webhooks

Advertisers can configure one HTTPS endpoint in Campaign Studio. The API is available under `/api/webhooks/conversions`. Use PUT to configure or disable delivery, GET to inspect configuration, GET `/deliveries` for paginated history, POST `/test` for a signed test, POST `/rotate-secret` to replace the signing secret, and POST `/deliveries/:id/replay` to requeue a dead delivery.

The secret is returned only on creation or rotation. Store it securely in the receiver. Verify `X-ZynClick-Signature` by calculating HMAC-SHA256 with the secret over the exact bytes of the timestamp, a period, and the raw request body. Compare the hex digest to `v1` using a constant-time comparison and reject timestamps outside your replay tolerance. Deduplicate using `X-ZynClick-Delivery` or the body ID. Return a 2xx status after durably accepting the event.

Conversion creation and outbox insertion occur in the same database transaction. Delivery is at least once. Network failures, 408, 425, 429 and server errors are retried with jitter, up to eight attempts. Other non-2xx responses become dead deliveries. Disabling an endpoint pauses its pending deliveries. Re-enabling resumes them. Redirects are never followed and DNS answers are checked and pinned on every request.

## Deployment

Set `WEBHOOK_ENCRYPTION_KEY` to a securely generated canonical base64 encoding of 32 random bytes on every API instance. Back it up securely and keep it stable. Changing it makes existing encrypted secrets unreadable until they are replaced. The worker runs with platform maintenance. Keep background jobs enabled on at least one instance.

Set `WEBHOOK_DELIVERY_ENABLED=false` on all instances to stop outbound deliveries and test sends during an incident. Conversion events continue to queue while delivery is stopped. Restore the setting to resume processing.

D1 applies `0008_conversion_webhooks.sql` through the normal migration runner. For PostgreSQL, after the conversion attribution schema is installed, apply `deploy/postgres/0007_conversion_webhooks.sql` with the database deployment process. The script creates the outbox tables and trigger. Endpoint enablement checks for the trigger. Regenerate Prisma clients after schema changes.

Set `WEBHOOK_DELIVERY_ENABLED=false` to pause the worker and test deliveries
globally. Queued events remain in the outbox and resume when delivery is
enabled again. Endpoint configuration remains available during the pause.

The SDK exports `verifyConversionWebhook(secret, rawBody, signatureHeader)`.
Pass the original request bytes and enforce a request body size limit before
verification. The default timestamp tolerance is 300 seconds.
