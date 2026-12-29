import { SupportTicketPriority } from '@prisma/client';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../middleware/auth';
import { validateBody, validateParams, validateQuery } from '../middleware/validate';
import { writeAuditLog } from '../services/audit.service';
import {
    createSupportTicket,
    listSupportTicketsForUser,
} from '../services/support-ticket.service';
import { apiResponse, getClientIP } from '../utils/helpers';
import { InvalidTicketHistoryCursorError } from '../utils/ticket-history-cursor';
import { idParamSchema } from '../utils/validation';
import { listSupportConversation, postSupportMessage, SupportConversationError } from '../services/support-conversation.service';
import { consumeWindow, LocalWindowCounter } from '../lib/window-counter';

const supportReplyCounter = new LocalWindowCounter(10000);
async function limitSupportReplies(request: FastifyRequest, reply: FastifyReply) {
    const { count, resetSeconds } = await consumeWindow('support_reply:' + request.user.id, 60, supportReplyCounter);
    if (count > 20) {
        return reply.header('Retry-After', resetSeconds).code(429)
            .send({ success: false, message: 'Too many replies. Please try again later.' });
    }
}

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
    fastify.get('/api/support/tickets/:id/messages', {
        preHandler: [authenticate, validateParams(idParamSchema), validateQuery(z.object({
            limit: z.coerce.number().int().min(1).max(50).default(20),
            cursor: z.string().min(1).max(128).optional(),
        }).strict())],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { limit, cursor } = request.query as { limit: number; cursor?: string };
        try {
            const data = await listSupportConversation(id, request.user, limit, cursor);
            return reply.header('Cache-Control', 'private, no-store').send(apiResponse(data));
        } catch (error) {
            if (error instanceof SupportConversationError) return reply.code(error.statusCode).send({ success: false, message: error.message });
            request.log.error({ err: error }, 'Support conversation read failed');
            return reply.code(500).send({ success: false, message: 'Unable to load conversation' });
        }
    });
    fastify.post('/api/support/tickets/:id/messages', {
        preHandler: [authenticate, validateParams(idParamSchema), validateBody(z.object({
            body: z.string().trim().min(1).max(4000),
            request_key: z.string().uuid(),
        }).strict()), limitSupportReplies],
    }, async (request, reply) => {
        const { id } = request.params as z.infer<typeof idParamSchema>;
        const { body, request_key } = request.body as { body: string; request_key: string };
        try {
            const result = await postSupportMessage(id, request.user, body, request_key);
            if (result.created) {
                await writeAuditLog({
                    actor: request.user, action: 'support.reply_added', entityType: 'support_ticket', entityId: id,
                    metadata: { message: 'A reply was added to the support conversation.' },
                });
            }
            return reply.code(result.created ? 201 : 200).header('Cache-Control', 'private, no-store').send(apiResponse(result.message));
        } catch (error) {
            if (error instanceof SupportConversationError) return reply.code(error.statusCode).send({ success: false, message: error.message });
            request.log.error({ err: error }, 'Support conversation write failed');
            return reply.code(500).send({ success: false, message: 'Unable to send message' });
        }
    });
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
