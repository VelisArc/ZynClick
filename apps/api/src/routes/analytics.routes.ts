import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CampaignBillingModel, CampaignStatus, Role } from '@prisma/client';
import { JWTPayload, requireAdmin, requireAdminOrAdvertiser, requireRole } from '../middleware/auth';
import { validateParams, validateQuery } from '../middleware/validate';
import {
    getCampaignAnalytics,
    getDailyBreakdown,
    getGeoDistribution,
    getTopCampaigns,
} from '../services/analytics.service';
import { apiResponse } from '../utils/helpers';
import { getPortfolioReport, portfolioCsv } from '../services/portfolio-report.service';
import { daysQuerySchema, idParamSchema } from '../utils/validation';

const topCampaignsQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(10),
});

const geoQuerySchema = z.object({
    campaign_id: z.string().min(1).optional(),
});

const portfolioQuerySchema = z.object({
    days: z.coerce.number().int().min(1).max(365).default(30),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    after: z.string().min(1).max(128).optional(),
    status: z.nativeEnum(CampaignStatus).optional(),
    billingModel: z.nativeEnum(CampaignBillingModel).optional(),
    as_of: z.string().datetime().refine(value => Date.parse(value) <= Date.now(), 'as_of cannot be in the future').optional(),
    asOf: z.string().datetime({ offset: true }).refine(value => {
        const time = Date.parse(value);
        return time >= 946684800000 && time <= Date.now();
    }, 'Cutoff must be a valid past timestamp').optional(),
    format: z.enum(['json', 'csv']).default('json'),
});

export default async function analyticsRoutes(fastify: FastifyInstance) {
    fastify.get(
        '/api/analytics/portfolio',
        { preHandler: [requireRole(Role.ADMIN, Role.ADVERTISER), validateQuery(portfolioQuerySchema)] },
        async (request, reply) => {
            const query = request.query as z.infer<typeof portfolioQuerySchema>;
            if (query.as_of && query.asOf && Date.parse(query.as_of) !== Date.parse(query.asOf)) {
                return reply.code(400).send({ success: false, message: 'Conflicting as_of and asOf timestamps' });
            }
            const cutoff = query.as_of ?? query.asOf;
            const report = await getPortfolioReport(request.user as JWTPayload, query, cutoff ? new Date(cutoff) : new Date());
            reply.header('Cache-Control', 'no-store');
            if (query.format === 'csv') {
                if (report.next_cursor) reply.header('X-Next-Cursor', report.next_cursor);
                return reply.type('text/csv; charset=utf-8')
                    .header('Content-Disposition', 'attachment; filename="campaign-portfolio.csv"')
                    .send(portfolioCsv(report.rows));
            }
            return reply.send(apiResponse(report));
        }
    );

    fastify.get(
        '/api/analytics/campaign/:id',
        {
            preHandler: [
                requireAdminOrAdvertiser,
                validateParams(idParamSchema),
                validateQuery(daysQuerySchema),
            ],
        },
        async (request, reply) => {
            try {
                const viewer = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { days } = request.query as z.infer<typeof daysQuerySchema>;

                const analytics = await getCampaignAnalytics(id, days, viewer);
                reply.send(apiResponse(analytics));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Campaign analytics not found';
                reply.status(404).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/analytics/campaign/:id/daily',
        {
            preHandler: [
                requireAdminOrAdvertiser,
                validateParams(idParamSchema),
                validateQuery(daysQuerySchema),
            ],
        },
        async (request, reply) => {
            try {
                const viewer = request.user as JWTPayload;
                const { id } = request.params as z.infer<typeof idParamSchema>;
                const { days } = request.query as z.infer<typeof daysQuerySchema>;

                const breakdown = await getDailyBreakdown(id, days, viewer);
                reply.send(apiResponse(breakdown));
            } catch (err) {
                const message =
                    err instanceof Error ? err.message : 'Failed to load daily analytics';
                reply.status(400).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/analytics/top-campaigns',
        { preHandler: [requireAdmin, validateQuery(topCampaignsQuerySchema)] },
        async (request, reply) => {
            try {
                const { limit } = request.query as z.infer<typeof topCampaignsQuerySchema>;
                const campaigns = await getTopCampaigns(limit);
                reply.send(apiResponse(campaigns));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load top campaigns';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.get(
        '/api/analytics/geo',
        { preHandler: [requireAdminOrAdvertiser, validateQuery(geoQuerySchema)] },
        async (request, reply) => {
            try {
                const viewer = request.user as JWTPayload;
                const { campaign_id } = request.query as z.infer<typeof geoQuerySchema>;
                const distribution = await getGeoDistribution(campaign_id, viewer);
                reply.send(apiResponse(distribution));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to load geo analytics';
                reply.status(400).send({ success: false, message });
            }
        }
    );
}
