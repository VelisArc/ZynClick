import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePublisher } from '../middleware/auth';
import { validateBody, validateQuery } from '../middleware/validate';
import { setPublisherUnitDelivery, UnitControlError } from '../services/publisher-unit-control.service';
import { writeAuditLog } from '../services/audit.service';
import { getPublisherInventoryReport, getPublisherUnitTrend, inventoryReportCsv } from '../services/publisher-inventory-report.service';
import { validateParams } from '../middleware/validate';
import { idParamSchema } from '../utils/validation';
import { apiResponse, getClientIP } from '../utils/helpers';

const querySchema = z.object({
    days: z.coerce.number().int().min(1).max(365).default(30),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    after: z.string().min(1).max(128).optional(),
    websiteId: z.string().min(1).max(128).optional(),
    state: z.enum(['ALL', 'ACTIVE', 'PAUSED', 'ARCHIVED']).default('ALL'),
    asOf: z.string().datetime({ offset: true }).refine(value => {
        const time = Date.parse(value);
        return time >= 946684800000 && time <= Date.now();
    }, 'asOf must be a valid past timestamp').optional(),
    format: z.enum(['json', 'csv']).default('json'),
}).strict();

export default async function publisherInventoryRoutes(app: FastifyInstance) {
    app.patch('/api/publishers/ad-units/:id/delivery', {
        preHandler: [requirePublisher, validateParams(idParamSchema),
            validateBody(z.object({ active: z.boolean() }).strict())],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { active } = request.body as { active: boolean };
        try {
            const unit = await setPublisherUnitDelivery(request.user.id, id, active);
            await writeAuditLog({ actor: request.user, action: active ? 'publisher.ad_unit_resumed' : 'publisher.ad_unit_paused',
                entityType: 'ad_unit', entityId: id, ip: getClientIP(request),
                userAgent: request.headers['user-agent'], metadata: { website_id: unit.website_id } });
            return reply.header('Cache-Control', 'no-store').send(apiResponse(unit));
        } catch (error) {
            if (error instanceof UnitControlError) return reply.code(error.statusCode).send({ success: false, message: error.message });
            throw error;
        }
    });
    app.get('/api/publishers/inventory-report/:id/daily', {
        preHandler: [requirePublisher, validateParams(idParamSchema), validateQuery(querySchema.pick({ days: true, asOf: true }))],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { days, asOf } = request.query as z.infer<typeof querySchema>;
        reply.header('Cache-Control', 'private, no-store');
        try {
            const result = await getPublisherUnitTrend(request.user.id, id, days, asOf);
            if (!result) return reply.status(404).send({ success: false, message: 'Ad unit not found' });
            return reply.send(apiResponse(result));
        } catch (error) {
            request.log.error({ err: error }, 'Publisher inventory trend failed');
            return reply.status(500).send({ success: false, message: 'Unable to load inventory trend' });
        }
    });
    app.get('/api/publishers/inventory-report', {
        preHandler: [requirePublisher, validateQuery(querySchema)],
    }, async (request, reply) => {
        const query = request.query as z.infer<typeof querySchema>;
        reply.header('Cache-Control', 'private, no-store');
        try {
            const report = await getPublisherInventoryReport(request.user.id, query);
            if (query.format === 'csv') {
                if (report.nextCursor) reply.header('X-Next-Cursor', report.nextCursor);
                reply.header('X-Report-As-Of', report.period.end);
                return reply.type('text/csv; charset=utf-8')
                    .header('Content-Disposition', 'attachment; filename="publisher-inventory.csv"')
                    .send(inventoryReportCsv(report));
            }
            return reply.send(apiResponse(report));
        } catch (error) {
            request.log.error({ err: error }, 'Publisher inventory report failed');
            return reply.status(500).send({ success: false, message: 'Unable to load inventory report' });
        }
    });
}
