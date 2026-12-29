const test = require('node:test');
const assert = require('node:assert/strict');
const { ZynClickClient, ZynClickApiError } = require('../dist');

test('traffic review writes are scoped and never automatically retried', async () => {
    const calls = [];
    const sdk = new ZynClickClient({
        origin: 'https://api.example.test', getAccessToken: () => 'admin-token', retries: 2,
        fetch: async (url, init) => {
            calls.push({ path: new URL(url).pathname, method: init.method, body: JSON.parse(init.body) });
            return Response.json({ success: false, message: 'busy' }, { status: 503 });
        },
    });
    await assert.rejects(sdk.openTrafficReview('campaign1', 3, 'Investigate traffic'), ZynClickApiError);
    await assert.rejects(sdk.updateTrafficReview('case1', { expectedVersion: 2, status: 'IN_REVIEW', note: 'Review started' }), ZynClickApiError);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].path, '/api/admin/traffic-quality/cases');
    assert.equal(calls[1].method, 'PATCH');
    assert.equal(calls[1].body.expectedVersion, 2);
});
