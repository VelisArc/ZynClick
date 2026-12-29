import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdminOrAdvertiser } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { deliveryScheduleSchema } from '../lib/delivery-schedule';
import { applyBulkSchedule, previewBulkSchedule } from '../services/bulk-delivery-schedule.service';
import { writeAuditLog } from '../services/audit.service';
import { apiResponse, getClientIP } from '../utils/helpers';

const id = z.string().min(1).max(128);
const unique = (items: Array<{ id: string }>) => new Set(items.map(item => item.id)).size === items.length;
const preview = z.object({
    ids: z.array(id).min(1).max(25).refine(ids => new Set(ids).size === ids.length),
    schedule: deliveryScheduleSchema.nullable(),
}).strict();
const apply = z.object({
    changes: z.array(z.object({ id, revision: z.string().regex(/^[a-f0-9]{64}$/),
        schedule: deliveryScheduleSchema.nullable() }).strict()).min(1).max(25).refine(unique),
}).strict();

export default async function bulkDeliveryScheduleRoutes(app: FastifyInstance) {
    app.post('/api/campaigns/bulk-delivery-schedule/preview', {
        preHandler: [requireAdminOrAdvertiser, validateBody(preview)],
    }, async (request, reply) => {
        const { ids, schedule } = request.body as z.infer<typeof preview>;
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse(
            await previewBulkSchedule(request.user.id, ids, schedule)));
    });
    app.post('/api/campaigns/bulk-delivery-schedule/apply', {
        preHandler: [requireAdminOrAdvertiser, validateBody(apply)],
    }, async (request, reply) => {
        const { changes } = request.body as z.infer<typeof apply>;
        const result = await applyBulkSchedule(request.user.id, changes);
        const auditFailures: string[] = [];
        for (const item of result.results) {
            if (!item.success) continue;
            try {
                await writeAuditLog({ actor: request.user, action: 'campaign.bulk_delivery_schedule_updated',
                    entityType: 'campaign', entityId: item.id, ip: getClientIP(request),
                    userAgent: request.headers['user-agent'], metadata: {
                        previous: item.previous ?? null, schedule: changes.find(c => c.id === item.id)?.schedule ?? null,
                    } }, { required: true });
            } catch (error) {
                auditFailures.push(item.id);
                request.log.error({ err: error, campaignId: item.id }, 'Bulk schedule audit failed');
            }
        }
        return reply.header('Cache-Control', 'private, no-store').send(apiResponse({ ...result, auditFailures }));
    });
}
