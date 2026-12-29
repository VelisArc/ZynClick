import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdminOrAdvertiser } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { conversionBatchSchema, conversionInputSchema } from '../lib/conversion-attribution';
import { ConversionError, getCampaignAttributionReport, getCampaignConversions, recordConversion, recordConversionBatch, setConversionTracking } from '../services/conversion-attribution.service';
import { conversionPerformanceCsv, getConversionPerformance } from '../services/conversion-performance.service';
import { conversionLagCsv, getConversionLag } from '../services/conversion-lag.service';
import { authenticateConversionKey, issueConversionKey, listConversionKeys, revokeConversionKey } from '../services/conversion-key.service';
import { writeAuditLog } from '../services/audit.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { idParamSchema } from '../utils/validation';

const reportQuery = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(128).optional(),
}).strict();
const attributionQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).strict();
const performanceQuery = z.object({
    days: z.coerce.number().int().min(1).max(90).default(30),
    format: z.enum(['json', 'csv']).default('json'),
}).strict();

function conversionFailure(error: unknown, reply: FastifyReply) {
    if (error instanceof ConversionError) return reply.code(error.statusCode).send({ success: false, message: error.message });
    throw error;
}

async function requireConversionWriter(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(zcv_\S*)$/i.exec(header.trim()) : null;
    if (!match) return requireAdminOrAdvertiser(request, reply);
    const user = await authenticateConversionKey(match[1]);
    if (!user) return reply.code(401).send({ success: false, message: 'Invalid or expired conversion key' });
    request.user = { id: user.id, email: user.email, role: user.role };
}

export default async function conversionRoutes(app: FastifyInstance) {
    app.get('/api/conversion-keys', { preHandler: [requireAdminOrAdvertiser] }, async (request, reply) => {
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await listConversionKeys(request.user.id)));
    });
    app.post('/api/conversion-keys', {
        preHandler: [requireAdminOrAdvertiser, validateBody(z.object({
            name: z.string().trim().min(1).max(80), days: z.number().int().min(1).max(365),
        }).strict())],
    }, async (request, reply) => {
        const { name, days } = request.body as { name: string; days: number };
        try {
            const key = await issueConversionKey(request.user.id, name, days);
            await writeAuditLog({ actor: request.user, action: 'conversion_key.issued', entityType: 'conversion_key',
                entityId: key.id, ip: getClientIP(request), userAgent: request.headers['user-agent'] });
            return reply.code(201).header('Cache-Control', 'private, no-store').send(apiResponse(key));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.delete('/api/conversion-keys/:id', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        try {
            await revokeConversionKey(request.user.id, id);
            await writeAuditLog({ actor: request.user, action: 'conversion_key.revoked', entityType: 'conversion_key',
                entityId: id, ip: getClientIP(request), userAgent: request.headers['user-agent'] });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse({ id }));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.get('/api/campaigns/:id/attribution-report', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(attributionQuery)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { days } = request.query as z.infer<typeof attributionQuery>;
        try {
            const result = await getCampaignAttributionReport(request.user.id, id, days);
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.get('/api/campaigns/:id/conversion-performance', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(performanceQuery)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { days, format } = request.query as z.infer<typeof performanceQuery>;
        try {
            const result = await getConversionPerformance(request.user.id, id, days);
            reply.header('Cache-Control', 'private, no-store');
            if (format === 'csv') {
                return reply.type('text/csv; charset=utf-8')
                    .header('Content-Disposition', 'attachment; filename="conversion-performance.csv"')
                    .send(conversionPerformanceCsv(result));
            }
            return reply.send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.get('/api/campaigns/:id/conversion-lag', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(performanceQuery)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { days, format } = request.query as z.infer<typeof performanceQuery>;
        try {
            const result = await getConversionLag(request.user.id, id, days);
            reply.header('Cache-Control', 'private, no-store');
            if (format === 'csv') return reply.type('text/csv; charset=utf-8')
                .header('Content-Disposition', 'attachment; filename="conversion-lag.csv"').send(conversionLagCsv(result));
            return reply.send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.patch('/api/campaigns/:id/conversion-tracking', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateBody(z.object({ enabled: z.boolean() }).strict())],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { enabled } = request.body as { enabled: boolean };
        try {
            const result = await setConversionTracking(request.user.id, id, enabled);
            await writeAuditLog({ actor: request.user, action: 'campaign.conversion_tracking_changed',
                entityType: 'campaign', entityId: id, ip: getClientIP(request),
                userAgent: request.headers['user-agent'], metadata: { enabled } });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.post('/api/conversions', {
        preHandler: [requireConversionWriter, validateBody(conversionInputSchema)],
    }, async (request, reply) => {
        try {
            const result = await recordConversion(request.user.id, request.body as z.infer<typeof conversionInputSchema>);
            return reply.code(result.created ? 201 : 200).header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.post('/api/conversions/batch', {
        preHandler: [requireConversionWriter, validateBody(conversionBatchSchema)],
    }, async (request, reply) => {
        const { items } = request.body as z.infer<typeof conversionBatchSchema>;
        try {
            const results = await recordConversionBatch(request.user.id, items);
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse({ results }));
        } catch (error) { return conversionFailure(error, reply); }
    });
    app.get('/api/campaigns/:id/conversions', {
        preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema), validateQuery(reportQuery)],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { limit, cursor } = request.query as z.infer<typeof reportQuery>;
        try {
            const result = await getCampaignConversions(request.user.id, id, limit, cursor);
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return conversionFailure(error, reply); }
    });
}
