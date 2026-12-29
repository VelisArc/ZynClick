import { SupportTicketPriority } from '@prisma/client';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { validateBody, validateQuery } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import {
    createSupportTicket,
    listSupportTicketsForUser,
} from '../services/support-ticket.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { InvalidTicketHistoryCursorError } from '../utils/ticket-history-cursor';

const supportTicketSchema = z.object({
    subject: z.string().trim().min(4).max(140),
    category: z.string().trim().min(2).max(48),
    message: z.string().trim().min(12).max(4000),
    priority: z.nativeEnum(SupportTicketPriority).optional(),
    attachment_url: z.string().trim().url().max(500).refine(value => {
        try { return ['http:', 'https:'].includes(new URL(value).protocol); }
        catch { return false; }
    }, 'Attachment URL must use HTTP or HTTPS').optional(),
    attachment_kind: z.string().trim().max(24).optional(),
    attachment_name: z.string().trim().max(180).optional(),
    attachment_size: z.coerce.number().int().min(0).max(20 * 1024 * 1024).optional(),
});

const supportTicketListQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().min(1).max(512).optional(),
});

export default async function supportRoutes(fastify: FastifyInstance) {
    fastify.get(
        '/api/support/tickets',
        { preHandler: [authenticate, validateQuery(supportTicketListQuerySchema)] },
        async (request, reply) => {
            try {
                const { limit, cursor } = request.query as z.infer<typeof supportTicketListQuerySchema>;
                const result = await listSupportTicketsForUser(request.user.id, limit || 24, cursor);
                reply.send(apiResponse(result));
            } catch (err) {
                if (err instanceof InvalidTicketHistoryCursorError) {
                    return reply.status(400).send({ success: false, message: err.message });
                }
                const message = err instanceof Error ? err.message : 'Failed to load support tickets';
                reply.status(500).send({ success: false, message });
            }
        }
    );

    fastify.post(
        '/api/support/tickets',
        { preHandler: [authenticate, validateBody(supportTicketSchema)] },
        async (request, reply) => {
            const payload = request.body as z.infer<typeof supportTicketSchema>;
            try {
                const ticket = await createSupportTicket({
                    userId: request.user.id,
                    subject: payload.subject,
                    category: payload.category,
                    message: payload.message,
                    priority: payload.priority,
                    attachmentUrl: payload.attachment_url,
                    attachmentKind: payload.attachment_kind,
                    attachmentName: payload.attachment_name,
                    attachmentSize: payload.attachment_size,
                    metadata: {
                        source: 'workspace_profile',
                    },
                });

                await writeAuditLog({
                    actor: {
                        id: request.user.id,
                        role: request.user.role,
                    },
                    action: 'support.ticket_created',
                    entityType: 'support_ticket',
                    entityId: ticket.id,
                    ip: getClientIP(request),
                    userAgent: request.headers['user-agent'],
                    metadata: {
                        subject: payload.subject,
                        category: payload.category,
                        priority: payload.priority || SupportTicketPriority.MEDIUM,
                        attachment_kind: payload.attachment_kind || null,
                    },
                });

                reply.status(201).send(apiResponse(ticket, 'Support ticket submitted'));
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to submit support ticket';
                reply.status(500).send({ success: false, message });
            }
        }
    );
}
