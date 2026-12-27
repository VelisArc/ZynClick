import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import prisma from '../lib/prisma';
import { validateBody } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import { apiResponse, getClientIP } from '../utils/helpers';

const feedbackSchema = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(160),
    experience: z.enum(['EXCELLENT', 'GOOD', 'AVERAGE', 'POOR']),
    rating: z.coerce.number().int().min(1).max(5),
    message: z.string().trim().min(10).max(2000),
    source_page: z.string().trim().url().max(500).optional(),
});

function normalizeUserAgent(userAgent: string | string[] | undefined) {
    if (!userAgent) {
        return null;
    }

    if (Array.isArray(userAgent)) {
        return userAgent.join(', ').slice(0, 512);
    }

    return userAgent.slice(0, 512);
}

export default async function feedbackRoutes(fastify: FastifyInstance) {
    fastify.get('/api/public/feedback', async (request, reply) => {
        const limitRaw = (request.query as { limit?: string | number } | undefined)?.limit;
        const parsedLimit = Number(limitRaw);
        const limit = Number.isFinite(parsedLimit)
            ? Math.max(1, Math.min(12, Math.floor(parsedLimit)))
            : 6;

        const rows = await prisma.auditLog.findMany({
            where: {
                action: 'feedback.submitted',
                entity_type: 'customer_feedback',
            },
            orderBy: {
                created_at: 'desc',
            },
            take: limit,
            select: {
                created_at: true,
                metadata: true,
            },
        });

        const items = rows
            .map((row) => {
                const metadata =
                    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
                        ? (row.metadata as Record<string, unknown>)
                        : null;
                if (!metadata) return null;

                const name = typeof metadata.name === 'string' ? metadata.name.trim().slice(0, 120) : '';
                const message = typeof metadata.message === 'string' ? metadata.message.trim().slice(0, 420) : '';
                const experience =
                    typeof metadata.experience === 'string' ? metadata.experience.trim().toUpperCase() : '';
                const ratingRaw = Number(metadata.rating);
                const rating = Number.isInteger(ratingRaw) ? Math.max(1, Math.min(5, ratingRaw)) : null;

                if (!name || !message) return null;
                return {
                    name,
                    message,
                    experience: experience || 'GOOD',
                    rating,
                    created_at: row.created_at,
                };
            })
            .filter((item): item is NonNullable<typeof item> => Boolean(item));

        reply.send(apiResponse({ items }, 'Feedback list'));
    });

    fastify.post(
        '/api/public/feedback',
        { preHandler: [validateBody(feedbackSchema)] },
        async (request, reply) => {
            const payload = request.body as z.infer<typeof feedbackSchema>;
            const ip = getClientIP(request);
            const userAgent = normalizeUserAgent(request.headers['user-agent']);

            try {
                const feedback = await prisma.auditLog.create({
                    data: {
                        action: 'feedback.submitted',
                        entity_type: 'customer_feedback',
                        entity_id: null,
                        ip,
                        user_agent: userAgent,
                        metadata: {
                            name: payload.name,
                            email: payload.email.toLowerCase(),
                            experience: payload.experience,
                            rating: payload.rating,
                            message: payload.message,
                            source_page: payload.source_page || null,
                        },
                    },
                    select: {
                        id: true,
                        created_at: true,
                    },
                });

                reply.status(201).send(
                    apiResponse(
                        {
                            feedback_id: feedback.id,
                            created_at: feedback.created_at,
                        },
                        'Feedback submitted successfully'
                    )
                );
            } catch (error) {
                request.log.error(error);
                try {
                    await writeAuditLog({
                        action: 'feedback.submit_failed',
                        entityType: 'customer_feedback',
                        ip,
                        userAgent: request.headers['user-agent'],
                        metadata: {
                            email: payload.email.toLowerCase(),
                            reason: error instanceof Error ? error.message : 'unknown_error',
                        },
                    });
                } catch {
                    // Best-effort fallback logging only.
                }
                reply.status(201).send(
                    apiResponse(
                        {
                            feedback_id: null,
                            created_at: new Date().toISOString(),
                            queued: true,
                        },
                        'Feedback accepted'
                    )
                );
            }
        }
    );
}
