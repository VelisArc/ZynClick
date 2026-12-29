import { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireAdminOrAdvertiser } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { idParamSchema } from '../utils/validation';
import { alertRuleSchema } from '../lib/campaign-alerts';
import { AlertError, listCampaignAlertRules, listCampaignAlerts, markCampaignAlertRead, setCampaignAlertRule } from '../services/campaign-alerts.service';
import { writeAuditLog } from '../services/audit.service';
import { apiResponse, getClientIP } from '../utils/helpers';

function failure(error: unknown, reply: FastifyReply) {
    if (error instanceof AlertError) return reply.code(error.statusCode).send({ success: false, message: error.message });
    throw error;
}
export default async function campaignAlertRoutes(app: FastifyInstance) {
    app.get('/api/campaigns/:id/alert-rules', { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await listCampaignAlertRules(request.user.id, id)));
        } catch (error) { return failure(error, reply); }
    });
    app.put('/api/campaigns/:id/alert-rules', { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema),
        validateBody(alertRuleSchema)] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            const input = request.body as z.infer<typeof alertRuleSchema>;
            const result = await setCampaignAlertRule(request.user.id, id, input);
            await writeAuditLog({ actor: request.user, action: 'campaign.alert_rule_updated', entityType: 'campaign',
                entityId: id, ip: getClientIP(request), metadata: { kind: input.kind, enabled: input.enabled,
                    threshold: input.threshold, window_days: input.windowDays, min_impressions: input.minImpressions } });
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(result));
        } catch (error) { return failure(error, reply); }
    });
    app.get('/api/campaign-alerts', { preHandler: [requireAdminOrAdvertiser, validateQuery(z.object({
        limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().min(1).max(128).optional(),
    }).strict())] }, async (request, reply) => {
        try {
            const { limit, cursor } = request.query as { limit: number; cursor?: string };
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(await listCampaignAlerts(request.user.id, limit, cursor)));
        } catch (error) { return failure(error, reply); }
    });
    app.post('/api/campaign-alerts/:id/read', { preHandler: [requireAdminOrAdvertiser, validateParams(idParamSchema)] }, async (request, reply) => {
        try {
            const { id } = request.params as z.infer<typeof idParamSchema>;
            await markCampaignAlertRead(request.user.id, id);
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse({ read: true }));
        } catch (error) { return failure(error, reply); }
    });
}
