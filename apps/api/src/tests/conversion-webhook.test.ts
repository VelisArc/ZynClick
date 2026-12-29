import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
    createWebhookSecret, decryptWebhookSecret, encryptWebhookSecret, parseWebhookUrl,
    resolveWebhookUrl, signWebhook, WebhookConfigurationError,
} from '../lib/conversion-webhook';
import { webhookRetryDelay } from '../services/conversion-webhook.service';

test('webhook secrets are encrypted and authenticated', () => {
    const previous = process.env.WEBHOOK_ENCRYPTION_KEY;
    try {
        process.env.WEBHOOK_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
        const secret = createWebhookSecret();
        const encrypted = encryptWebhookSecret(secret);
        assert.ok(!encrypted.includes(secret));
        assert.equal(decryptWebhookSecret(encrypted), secret);
        process.env.WEBHOOK_ENCRYPTION_KEY = Buffer.alloc(32, 2).toString('base64');
        assert.throws(() => decryptWebhookSecret(encrypted));
        process.env.WEBHOOK_ENCRYPTION_KEY = '';
        assert.throws(() => encryptWebhookSecret(secret), WebhookConfigurationError);
    } finally {
        if (previous === undefined) delete process.env.WEBHOOK_ENCRYPTION_KEY;
        else process.env.WEBHOOK_ENCRYPTION_KEY = previous;
    }
});

test('destinations require HTTPS and public addresses', async () => {
    for (const url of ['http://example.com', 'https://user@example.com', 'https://example.com:8443', 'https://example.com/#x']) {
        assert.throws(() => parseWebhookUrl(url), WebhookConfigurationError);
    }
    for (const url of ['https://127.0.0.1', 'https://169.254.169.254', 'https://[::1]']) {
        await assert.rejects(resolveWebhookUrl(url, AbortSignal.timeout(1000)), WebhookConfigurationError);
    }
    const target = await resolveWebhookUrl('https://1.1.1.1/hook', AbortSignal.timeout(1000));
    assert.equal(target.address, '1.1.1.1');
});

test('signatures and retry backoff are deterministic', () => {
    assert.equal(signWebhook('secret', 123, '{"a":1}'),
        createHmac('sha256', 'secret').update('123.{"a":1}').digest('hex'));
    assert.equal(webhookRetryDelay(1, 0), 2500);
    assert.equal(webhookRetryDelay(2, 1), 10000);
    assert.ok(webhookRetryDelay(100, 1) <= 3600000);
});
