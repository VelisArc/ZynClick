import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdminOrAdvertiser } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { WebhookConfigurationError } from '../lib/conversion-webhook';
import {
    configureWebhook, getWebhookEndpoint, listWebhookDeliveries, replayWebhookDelivery,
    rotateWebhookSecret, testWebhook, WebhookError,
} from '../services/conversion-webhook.service';
import { apiResponse } from '../utils/helpers';
import { idParamSchema } from '../utils/validation';
import { consumeWindow, LocalWindowCounter } from '../lib/window-counter';

const testCounter = new LocalWindowCounter(10000);
async function limitWebhookTests(request: FastifyRequest, reply: FastifyReply) {
    const { count, resetSeconds } = await consumeWindow('webhook_test:' + request.user.id, 60, testCounter);
    if (count > 5) {
        return reply.header('Retry-After', resetSeconds).code(429)
            .send({ success: false, message: 'Too many webhook tests. Try again later.' });
    }
}

function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof WebhookError) return reply.code(error.statusCode).send({ success: false, message: error.message });
    if (error instanceof WebhookConfigurationError) {
        return reply.code(503).send({ success: false, message: 'Webhook encryption is unavailable' });
    }
    throw error;
}

export default async function conversionWebhookRoutes(app: FastifyInstance) {
    app.get('/api/webhooks/conversions', { preHandler: [requireAdminOrAdvertiser] }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        return reply.send(apiResponse(await getWebhookEndpoint(request.user.id)));
    });
    app.put('/api/webhooks/conversions', {
        preHandler: [requireAdminOrAdvertiser, validateBody(z.object({
            url: z.string().min(1).max(2048), enabled: z.boolean(),
        }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const { url, enabled } = request.body as { url: string; enabled: boolean };
        try { return reply.send(apiResponse(await configureWebhook(request.user.id, url, enabled))); }
        catch (error) { return failure(error, reply); }
    });
    app.post('/api/webhooks/conversions/rotate-secret', { preHandler: [requireAdminOrAdvertiser] }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        try { return reply.send(apiResponse(await rotateWebhookSecret(request.user.id))); }
        catch (error) { return failure(error, reply); }
    });
    app.post('/api/webhooks/conversions/test', { preHandler: [requireAdminOrAdvertiser, limitWebhookTests] }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        try { return reply.send(apiResponse(await testWebhook(request.user.id))); }
        catch (error) { return failure(error, reply); }
    });
    app.get('/api/webhooks/conversions/deliveries', {
        preHandler: [requireAdminOrAdvertiser, validateQuery(z.object({
            limit: z.coerce.number().int().min(1).max(100).default(30),
            cursor: z.string().min(1).max(128).optional(),
        }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const { limit, cursor } = request.query as { limit: number; cursor?: string };
        try { return reply.send(apiResponse(await listWebhookDeliveries(request.user.id, limit, cursor))); }
        catch (error) { return failure(error, reply); }
    });
    app.post('/api/webhooks/conversions/deliveries/:id/replay', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const { id } = request.params as { id: string };
        try { return reply.send(apiResponse(await replayWebhookDelivery(request.user.id, id))); }
        catch (error) { return failure(error, reply); }
    });
}
