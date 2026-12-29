import { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { apiResponse } from '../utils/helpers';
import { idParamSchema } from '../utils/validation';
import {
    getTrafficReview, listTrafficReviews, openTrafficReview, REVIEW_STATUSES,
    TrafficReviewError, updateTrafficReview,
} from '../services/traffic-review.service';

const status = z.enum(REVIEW_STATUSES);
const note = z.string().trim().min(8).max(2000);
const limit = z.coerce.number().int().min(1).max(100).default(30);
function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof TrafficReviewError) return reply.code(error.statusCode).send({ success: false, message: error.message });
    throw error;
}

export default async function trafficReviewRoutes(app: FastifyInstance) {
    app.get('/api/admin/traffic-quality/cases', {
        preHandler: [requireAdmin, validateQuery(z.object({ limit, after: z.string().min(1).max(128).optional(),
            status: status.optional(), campaignId: z.string().min(1).max(128).optional() }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const q = request.query as { limit: number; after?: string; status?: typeof REVIEW_STATUSES[number]; campaignId?: string };
        try { return reply.send(apiResponse(await listTrafficReviews(q.limit, q.after, q.status, q.campaignId))); }
        catch (error) { return failure(error, reply); }
    });
    app.post('/api/admin/traffic-quality/cases', {
        preHandler: [requireAdmin, validateBody(z.object({
            campaignId: z.string().min(1).max(128), days: z.number().int().min(1).max(7), note,
        }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const body = request.body as { campaignId: string; days: number; note: string };
        try { return reply.code(201).send(apiResponse(await openTrafficReview(body.campaignId, body.days, request.user.id, body.note))); }
        catch (error) { return failure(error, reply); }
    });
    app.get('/api/admin/traffic-quality/cases/:id', {
        preHandler: [requireAdmin, validateParams(idParamSchema), validateQuery(z.object({
            limit, beforeVersion: z.coerce.number().int().min(1).optional(),
        }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const { id } = request.params as { id: string };
        const q = request.query as { limit: number; beforeVersion?: number };
        try { return reply.send(apiResponse(await getTrafficReview(id, q.limit, q.beforeVersion))); }
        catch (error) { return failure(error, reply); }
    });
    app.patch('/api/admin/traffic-quality/cases/:id', {
        preHandler: [requireAdmin, validateParams(idParamSchema), validateBody(z.object({
            expectedVersion: z.number().int().min(1), status: status.optional(),
            refreshDays: z.number().int().min(1).max(7).optional(), note,
        }).strict())],
    }, async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const { id } = request.params as { id: string };
        const body = request.body as Parameters<typeof updateTrafficReview>[2];
        try { return reply.send(apiResponse(await updateTrafficReview(id, request.user.id, body))); }
        catch (error) { return failure(error, reply); }
    });
}
