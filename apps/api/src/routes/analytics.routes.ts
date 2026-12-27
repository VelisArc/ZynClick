import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { JWTPayload, requireAdmin, requireAdminOrAdvertiser } from '../middleware/auth';
import { validateParams, validateQuery } from '../middleware/validate';
import {
    getCampaignAnalytics,
    getDailyBreakdown,
    getGeoDistribution,
    getTopCampaigns,
} from '../services/analytics.service';
import { apiResponse } from '../utils/helpers';
import { daysQuerySchema, idParamSchema } from '../utils/validation';

const topCampaignsQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(10),
});

const geoQuerySchema = z.object({
    campaign_id: z.string().min(1).optional(),
});

export default async function analyticsRoutes(fastify: FastifyInstance) {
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
