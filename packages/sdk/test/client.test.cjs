const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ZynClickClient, ZynClickApiError, verifyConversionWebhook } = require('../dist');
const { createHmac } = require('node:crypto');

const response = (data, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const ok = data => response({ success: true, data });
const client = fetch => new ZynClickClient({
    origin: 'https://api.example.test', getAccessToken: () => 'session-token', fetch, retries: 1,
});

test('campaign delivery controls use scoped routes and do not retry writes', async () => {
    const calls = [];
    const sdk = client(async (url, init) => {
        calls.push({ path: new URL(url).pathname, method: init.method, body: init.body });
        return ok({ id: 'campaign', policy: null, invalid: false });
    });
    await sdk.campaignFrequencyPolicy('campaign');
    await sdk.setCampaignFrequencyPolicy('campaign', { limit: 2, windowSeconds: 3600, identity: 'VISITOR', scope: 'CAMPAIGN' });
    await sdk.setInventoryDomainPolicy('campaign', { allow: ['example.com'], block: [] });
    assert.deepEqual(calls.map(c => [c.method, c.path]), [
        ['GET', '/api/campaigns/campaign/frequency-policy'],
        ['PUT', '/api/campaigns/campaign/frequency-policy'],
        ['PUT', '/api/campaigns/campaign/inventory-domain-policy'],
    ]);
    assert.equal(JSON.parse(calls[1].body).policy.limit, 2);
    let attempts = 0;
    const failing = client(async () => { attempts++; throw new TypeError('network failure'); });
    await assert.rejects(failing.setCampaignFrequencyPolicy('campaign', null), /network failure/);
    assert.equal(attempts, 1);
});

test('daily spend controls validate amounts and use the campaign endpoint', async () => {
    const calls = [];
    const sdk = client(async (url, init) => {
        calls.push({ path: new URL(url).pathname, method: init.method, body: init.body });
        return ok({ id: 'campaign', limit: 50 });
    });
    await sdk.campaignDailySpend('campaign');
    await sdk.setCampaignDailySpendLimit('campaign', 50);
    assert.equal(calls[0].path, '/api/campaigns/campaign/daily-spend-limit');
    assert.equal(calls[1].method, 'PUT');
    assert.deepEqual(JSON.parse(calls[1].body), { limit: 50 });
    assert.throws(() => sdk.setCampaignDailySpendLimit('campaign', 0), RangeError);
    assert.throws(() => sdk.setCampaignDailySpendLimit('campaign', 1.001), RangeError);
});

test('requires a secure origin and blocks resource path injection', () => {
    for (const origin of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/api', 'https://example.test/?x=1']) {
        assert.throws(() => new ZynClickClient({ origin, getAccessToken: () => 'token' }));
    }
    assert.doesNotThrow(() => new ZynClickClient({ origin: 'http://localhost:3000', getAccessToken: () => 'token' }));
    assert.throws(() => client(() => {}).conversions('../other'));
});

test('retries conversion with the identical payload and bearer, without following redirects', async () => {
    const calls = [];
    const sdk = client(async (url, init) => {
        calls.push({ url: String(url), init });
        return calls.length === 1 ? response({ message: 'busy' }, 503, { 'retry-after': '0' })
            : ok({ created: false, conversion: { id: 'c1' } });
    });
    const result = await sdk.recordConversion({ campaignId: 'p1', clickId: 'k1', externalId: 'order:1', valueMinor: 120 });
    assert.equal(result.created, false);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.example.test/api/conversions');
    assert.equal(calls[0].init.body, calls[1].init.body);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer session-token');
    assert.equal(calls[0].init.redirect, 'error');
    assert.equal(calls[0].init.credentials, 'omit');
});

test('surfaces conflicts and long rate limits without retrying', async () => {
    for (const [status, headers] of [[409, {}], [429, { 'retry-after': '60' }]]) {
        let calls = 0;
        const sdk = client(async () => { calls++; return response({ message: 'rejected' }, status, headers); });
        await assert.rejects(sdk.replyToSupport('t1', 'hello', 'uuid'), error =>
            error instanceof ZynClickApiError && error.status === status && error.message === 'rejected');
        assert.equal(calls, 1);
    }
});

test('does not retry tracking changes or malformed success envelopes', async () => {
    let calls = 0;
    const sdk = client(async () => { calls++; return response({ message: 'busy' }, 503); });
    await assert.rejects(sdk.setConversionTracking('p1', true), ZynClickApiError);
    assert.equal(calls, 1);
    calls = 0;
    await assert.rejects(client(async () => { calls++; return response('invalid'); }).portfolio(), /Invalid API response/);
    assert.equal(calls, 1);
});

test('portfolio iteration pins the cutoff and detects cursor loops', async () => {
    const urls = [];
    const end = '2026-12-29T00:00:00.000Z';
    const sdk = client(async url => {
        urls.push(new URL(url));
        return ok({ period: { end }, rows: [{ id: String(urls.length) }], next_cursor: 'same' });
    });
    const rows = [];
    await assert.rejects(async () => { for await (const row of sdk.portfolioRows({ days: 7 })) rows.push(row); }, /Repeated/);
    assert.equal(rows.length, 2);
    assert.equal(urls[0].searchParams.get('asOf'), null);
    assert.equal(urls[1].searchParams.get('asOf'), end);
    assert.equal(urls[1].searchParams.get('after'), 'same');
});

test('honors caller cancellation and limits response size', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    let calls = 0;
    await assert.rejects(client(async () => { calls++; return ok({}); }).portfolio({ signal: controller.signal }), /cancelled/);
    assert.equal(calls, 0);
    await assert.rejects(client(async () => new Response('x'.repeat(4 * 1024 * 1024 + 1))).portfolio(), /size limit/);
});

test('support replies retain caller-provided idempotency key', async () => {
    let sent;
    await client(async (url, init) => {
        sent = { url: String(url), body: JSON.parse(init.body) };
        return ok({ id: 'm1' });
    }).replyToSupport('ticket1', 'hello', '123e4567-e89b-12d3-a456-426614174000');
    assert.equal(sent.url, 'https://api.example.test/api/support/tickets/ticket1/messages');
    assert.equal(sent.body.request_key, '123e4567-e89b-12d3-a456-426614174000');
});

test('verifies raw webhook bytes and rejects expired or modified messages', () => {
    const body = Buffer.from('{"type":"conversion.created"}');
    const signature = 't=1234,v1=' + createHmac('sha256', 'secret').update('1234.').update(body).digest('hex');
    assert.equal(verifyConversionWebhook('secret', body, signature, { nowSeconds: 1240 }), true);
    assert.equal(verifyConversionWebhook('secret', body, signature, { nowSeconds: 1600 }), false);
    assert.equal(verifyConversionWebhook('secret', body.toString() + ' ', signature, { nowSeconds: 1240 }), false);
    assert.equal(verifyConversionWebhook('secret', body, 'bad', { nowSeconds: 1240 }), false);
});

test('replay accepts the composite delivery ID', async () => {
    let path;
    await client(async url => { path = new URL(url).pathname; return ok({ id: 'a:b' }); }).replayWebhookDelivery('a:b');
    assert.equal(path, '/api/webhooks/conversions/deliveries/a%3Ab/replay');
});

test('conversion batches stream bounded requests with global indices', async () => {
    const calls = [];
    const sdk = client(async (url, init) => {
        const { items } = JSON.parse(init.body);
        calls.push({ url: String(url), items });
        return ok({ results: items.map((_, index) => ({ index, status: 200 })) });
    });
    const items = Array.from({ length: 43 }, (_, index) => ({
        campaignId: 'p1', clickId: 'c1', externalId: 'order-' + index, valueMinor: index,
    }));
    const results = [];
    for await (const result of sdk.recordConversionBatches(items)) results.push(result);
    assert.deepEqual(calls.map(call => call.items.length), [40, 3]);
    assert.equal(calls[0].url, 'https://api.example.test/api/conversions/batch');
    assert.deepEqual(results.map(result => result.index), items.map((_, index) => index));
    assert.throws(() => sdk.recordConversions([]), RangeError);
});
