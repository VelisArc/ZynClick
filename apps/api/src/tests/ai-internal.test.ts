import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';

test('AI bridge rejects unauthenticated and malformed requests before database access', async () => {
    process.env.AI_INTERNAL_API_KEY = 'test-only-bridge-key-with-at-least-32-characters';
    const { default: routes } = await import('../routes/ai-internal.routes');
    const app = Fastify();
    await app.register(routes);
    const path = '/api/internal/ai/feedback-events';
    try {
        const unauthorized = await app.inject({ method: 'POST', url: path, payload: {} });
        assert.equal(unauthorized.statusCode, 401);
        const invalid = await app.inject({
            method: 'POST', url: path,
            headers: { 'x-zynclick-internal-key': process.env.AI_INTERNAL_API_KEY },
            payload: { since: 'invalid', limit: 1001 },
        });
        assert.equal(invalid.statusCode, 400);
        const invalidSnapshot = await app.inject({
            method: 'POST', url: '/api/internal/ai/model-snapshot',
            headers: { 'x-zynclick-internal-key': process.env.AI_INTERNAL_API_KEY },
            payload: { model_key: 'live', source: 'test', ctr: 2 },
        });
        assert.equal(invalidSnapshot.statusCode, 400);
    } finally {
        await app.close();
        delete process.env.AI_INTERNAL_API_KEY;
    }
});
