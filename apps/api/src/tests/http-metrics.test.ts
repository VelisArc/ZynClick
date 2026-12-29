import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { HttpMetrics, registerHttpMetrics, validMetricsToken } from '../lib/http-metrics';

test('histograms are cumulative and cardinality is bounded', () => {
    const metrics = new HttpMetrics();
    metrics.observe('GET', '/items/:id', 200, 0.04);
    metrics.observe('GET', '/items/:id', 200, 0.2);
    const output = metrics.render();
    assert.match(output, /route="\/items\/:id",status="2xx",le="0.05"} 1/);
    assert.match(output, /route="\/items\/:id",status="2xx",le="0.25"} 2/);
    for (let i = 0; i < 600; i++) metrics.observe('GET', `/route-${i}`, 200, 1);
    assert.match(metrics.render(), /route="overflow"/);
});

test('scrape endpoint requires a configured bearer token and uses route templates', async () => {
    const secret = 'a'.repeat(32);
    const app = Fastify();
    registerHttpMetrics(app, secret);
    app.get('/items/:id', async () => ({ ok: true }));
    try {
        assert.equal(validMetricsToken('Bearer wrong', secret), false);
        assert.equal((await app.inject('/metrics')).statusCode, 401);
        await app.inject('/items/private-value?secret=hidden');
        const response = await app.inject({ url: '/metrics', headers: { authorization: `Bearer ${secret}` } });
        assert.equal(response.statusCode, 200);
        assert.match(response.body, /route="\/items\/:id"/);
        assert.doesNotMatch(response.body, /private-value|hidden|secret=/);
    } finally { await app.close(); }
});

test('scraping is disabled without a configured token', async () => {
    const app = Fastify();
    registerHttpMetrics(app, '');
    try { assert.equal((await app.inject('/metrics')).statusCode, 404); }
    finally { await app.close(); }
});
