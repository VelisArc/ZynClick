const assert = require('node:assert/strict');
const test = require('node:test');
const { ZynClickClient } = require('../dist');

function envelope(data, status = 200) {
    return new Response(JSON.stringify({ success: true, data }), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

test('alert, schedule, and campaign lifecycle SDK methods use exact API routes and retry safety', async () => {
    const calls = [];
    const client = new ZynClickClient({
        origin: 'https://api.example.test',
        getAccessToken: () => 'tok',
        retries: 2,
        fetch: async (url, init) => {
            calls.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
            if (url.pathname.endsWith('/alert-rules') && init.method === 'GET') return envelope([]);
            if (url.pathname.endsWith('/alert-rules') && init.method === 'PUT') return envelope({ id: 'r1', kind: 'BUDGET_PERCENT' });
            if (url.pathname.endsWith('/campaign-alerts')) return envelope({ items: [], unread: 0, next_cursor: null });
            if (url.pathname.endsWith('/read')) return envelope({ read: true });
            if (url.pathname.endsWith('/delivery-schedule') && init.method === 'GET') return envelope({ id: 'c1', schedule: null, invalid: false });
            if (url.pathname.endsWith('/delivery-schedule') && init.method === 'PUT') return envelope({ id: 'c1', schedule: { timezone: 'UTC', windows: [] }, invalid: false });
            if (url.pathname.endsWith('/delivery-schedule') && init.method === 'DELETE') return envelope({ id: 'c1', schedule: null, invalid: false });
            if (url.pathname.endsWith('/bulk-status')) return envelope({ results: [{ id: 'c1', success: true }], succeeded: 1 });
            if (url.pathname.endsWith('/submit-review')) return envelope({ id: 'c1', status: 'PENDING' });
            if (url.pathname.endsWith('/pacing')) return envelope({ status: 'ACTIVE' });
            if (url.pathname.endsWith('/insights')) return envelope({ period: { days: 14 } });
            if (url.pathname.endsWith('/forecast')) return envelope({ estimated_impressions: 1000 });
            if (url.pathname.endsWith('/creative-preflight')) return envelope({ ok: true });
            if (url.pathname.endsWith('/history')) return envelope({ items: [], next_cursor: null });
            return envelope({});
        },
    });

    await client.campaignAlertRules('c1');
    await client.setCampaignAlertRule('c1', { kind: 'BUDGET_PERCENT', threshold: 80, windowDays: 1, minImpressions: 100, enabled: true });
    await client.campaignAlerts({ limit: 10, cursor: 'cur1' });
    await client.markCampaignAlertRead('a1');
    await client.deliverySchedule('c1');
    await client.setDeliverySchedule('c1', { timezone: 'UTC', windows: [{ day: 1, start: 0, end: 1440 }] });
    await client.deleteDeliverySchedule('c1');
    await client.previewDeliverySchedule({ timezone: 'UTC', windows: [{ day: 1, start: 0, end: 1440 }] }, { days: 7 });
    await client.previewBulkDeliverySchedule(['c1'], null);
    await client.applyBulkDeliverySchedule([{ id: 'c1', revision: 'a'.repeat(64), schedule: null }]);
    await client.campaignPacing('c1');
    await client.campaignInsights('c1', { days: 14 });
    await client.forecastCampaign({ budget: 1000, bid: 10, billingModel: 'CPM', ctrPercent: 1, days: 30 });
    await client.creativePreflight('c1');
    await client.campaignHistory('c1', { limit: 20 });
    await client.submitCampaignForReview('c1');
    await client.bulkCampaignStatus(['c1'], 'PAUSED');

    assert.equal(calls[0].url.pathname, '/api/campaigns/c1/alert-rules');
    assert.equal(calls[1].method, 'PUT');
    assert.equal(calls[2].url.searchParams.get('cursor'), 'cur1');
    assert.equal(calls[3].url.pathname, '/api/campaign-alerts/a1/read');
    assert.equal(calls[6].method, 'DELETE');
    assert.equal(calls[9].url.pathname, '/api/campaigns/bulk-delivery-schedule/apply');
    assert.equal(calls[11].url.searchParams.get('days'), '14');
    assert.equal(calls[15].url.pathname, '/api/campaigns/c1/submit-review');
    assert.equal(calls[16].url.pathname, '/api/campaigns/bulk-status');

    assert.throws(() => client.setCampaignAlertRule('c1', { kind: 'CTR_BELOW', threshold: 1, windowDays: 99, minImpressions: 100, enabled: true }), RangeError);
    assert.throws(() => client.bulkCampaignStatus([], 'PAUSED'), RangeError);
});

test('publisher, knowledge, security, export, and admin operations SDK methods work and reject bad input', async () => {
    const calls = [];
    const client = new ZynClickClient({
        origin: 'https://api.example.test',
        getAccessToken: () => 'tok',
        retries: 0,
        fetch: async (url, init) => {
            calls.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
            return envelope({ ok: true });
        },
    });

    await client.publisherInventoryReport({ days: 7, limit: 25, state: 'ACTIVE', asOf: '2026-01-01T00:00:00Z' });
    await client.publisherUnitTrend('u1', { days: 7 });
    await client.publisherUnitReport({ days: 30, limit: 25, after: 'u0', asOf: '2026-01-01T00:00:00Z' });
    await client.setAdUnitDelivery('u1', false);
    await client.issueRtbToken();
    await client.supportKnowledge({ search: 'billing', limit: 10 });
    await client.supportKnowledgeArticle('art1');
    await client.rateSupportKnowledge('art1', true);
    await client.securityActivity({ limit: 10 });
    await client.exportAccountSection('campaigns', { limit: 50 });
    await client.maintenanceDiagnostics();
    await client.runMaintenanceJob('cashfree_payouts');
    await client.searchAuditLogs({ action: 'campaign.updated', limit: 20 });
    await client.trafficQualityReport({ days: 3, limit: 25 });
    await client.supportQueueHealth();
    await client.payoutDiagnostics();
    await client.reconcilePayouts();
    await client.eventPipelineDiagnostics();
    await client.replayDeadDeliveryEvents(50);

    assert.equal(calls[2].url.pathname, '/api/publishers/reports/ad-units');
    assert.equal(calls[2].url.searchParams.get('as_of'), '2026-01-01T00:00:00Z');
    assert.equal(calls[3].method, 'PATCH');
    assert.deepEqual(calls[3].body, { active: false });
    assert.equal(calls[4].url.pathname, '/api/publishers/rtb-token');
    assert.equal(calls[9].url.pathname, '/api/auth/data-export/campaigns');
    assert.equal(calls[11].url.pathname, '/api/admin/maintenance/cashfree_payouts/run');
    assert.equal(calls[18].url.pathname, '/api/admin/operations/event-pipeline/replay');
    assert.deepEqual(calls[18].body, { limit: 50 });

    assert.throws(() => client.replayDeadDeliveryEvents(0), RangeError);
    assert.throws(() => client.trafficQualityReport({ days: 14 }), RangeError);
});

test('non-idempotent SDK writes never retry on 503', async () => {
    let attempts = 0;
    const client = new ZynClickClient({
        origin: 'https://api.example.test',
        getAccessToken: () => 'tok',
        retries: 3,
        fetch: async () => {
            attempts++;
            return new Response(JSON.stringify({ success: false, message: 'busy' }), {
                status: 503,
                headers: { 'content-type': 'application/json' },
            });
        },
    });
    await assert.rejects(() => client.reconcilePayouts(), /busy/);
    assert.equal(attempts, 1);
    attempts = 0;
    await assert.rejects(() => client.runMaintenanceJob('campaign_alerts'), /busy/);
    assert.equal(attempts, 1);
});
