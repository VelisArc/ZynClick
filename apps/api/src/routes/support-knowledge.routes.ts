import { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate, requireAdmin } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { idParamSchema } from '../utils/validation';
import { apiResponse, getClientIP } from '../utils/helpers';
import { writeAuditLog } from '../services/audit.service';
import { createKnowledgeArticle, getKnowledgeArticle, KnowledgeError, listKnowledge,
    listKnowledgeHistory, rateKnowledgeArticle, restoreKnowledgeVersion, updateKnowledgeArticle } from '../services/support-knowledge.service';
import { consumeWindow, LocalWindowCounter } from '../lib/window-counter';

const article = z.object({
    title: z.string().trim().min(4).max(160),
    category: z.string().trim().regex(/^[A-Z0-9_]{2,48}$/),
    body: z.string().trim().min(20).max(20000),
}).strict();
const create = article.extend({ slug: z.string().trim().min(3).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) });
const update = article.extend({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']), version: z.number().int().min(1) });
const search = z.object({
    search: z.string().trim().max(120).optional(), category: z.string().trim().regex(/^[A-Z0-9_]{2,48}$/).optional(),
    after: z.string().min(1).max(128).optional(), limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
const feedbackCounter = new LocalWindowCounter(10000);
function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof KnowledgeError) return reply.code(error.statusCode).send({ success: false, message: error.message });
    throw error;
}

export default async function supportKnowledgeRoutes(app: FastifyInstance) {
    for (const admin of [false, true]) {
        const base = admin ? '/api/admin/support/knowledge' : '/api/support/knowledge';
        const auth = admin ? requireAdmin : authenticate;
        app.get(base, { preHandler: [auth, validateQuery(search)] }, async (request, reply) => {
            try {
                const query = request.query as z.infer<typeof search>;
                return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await listKnowledge({ ...query, admin })));
            } catch (error) { return failure(error, reply); }
        });
        app.get(base + '/:id', { preHandler: [auth, validateParams(idParamSchema)] }, async (request, reply) => {
            try {
                const { id } = request.params as z.infer<typeof idParamSchema>;
                return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await getKnowledgeArticle(id, request.user.id, admin)));
            } catch (error) { return failure(error, reply); }
        });
    }
    app.post('/api/admin/support/knowledge', { preHandler: [requireAdmin, validateBody(create)] }, async (request, reply) => {
        try {
            const result = await createKnowledgeArticle(request.user.id, request.body as z.infer<typeof create>);
            await writeAuditLog({ actor: request.user, action: 'support.knowledge_created', entityType: 'support_article',
                entityId: result.id, ip: getClientIP(request) });
            return reply.code(201).header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return failure(error, reply); }
    });
    app.put('/api/admin/support/knowledge/:id', { preHandler: [requireAdmin, validateParams(idParamSchema), validateBody(update)] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const result = await updateKnowledgeArticle(request.user.id, id, request.body as z.infer<typeof update>);
            await writeAuditLog({ actor: request.user, action: 'support.knowledge_updated', entityType: 'support_article',
                entityId: id, ip: getClientIP(request), metadata: { status: result.status, version: result.version } });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return failure(error, reply); }
    });
    app.get('/api/admin/support/knowledge/:id/history', { preHandler: [requireAdmin, validateParams(idParamSchema),
        validateQuery(z.object({ before: z.coerce.number().int().min(1).optional() }).strict())] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const { before } = request.query as { before?: number };
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await listKnowledgeHistory(id, before)));
        } catch (error) { return failure(error, reply); }
    });
    app.post('/api/admin/support/knowledge/:id/restore', { preHandler: [requireAdmin, validateParams(idParamSchema),
        validateBody(z.object({ version: z.number().int().min(1), expected_version: z.number().int().min(1) }).strict())] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const { version, expected_version } = request.body as { version: number; expected_version: number };
            const result = await restoreKnowledgeVersion(request.user.id, id, version, expected_version);
            await writeAuditLog({ actor: request.user, action: 'support.knowledge_restored', entityType: 'support_article',
                entityId: id, ip: getClientIP(request), metadata: { restored_version: version, version: result.version } });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return failure(error, reply); }
    });
    app.post('/api/support/knowledge/:id/feedback', { preHandler: [authenticate, validateParams(idParamSchema),
        validateBody(z.object({ helpful: z.boolean() }).strict())] }, async (request, reply) => {
        const window = await consumeWindow('knowledge_feedback:' + request.user.id, 60, feedbackCounter);
        if (window.count > 30) return reply.header('Retry-After', window.resetSeconds).code(429)
            .send({ success: false, message: 'Too many feedback requests' });
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const { helpful } = request.body as { helpful: boolean };
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await rateKnowledgeArticle(request.user.id, id, helpful)));
        } catch (error) { return failure(error, reply); }
    });
}
