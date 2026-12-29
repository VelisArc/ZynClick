import { Prisma, Role, SupportTicketStatus } from '@prisma/client';
import prisma from '../lib/prisma';
import path from 'node:path';

export class SupportConversationError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}

type Viewer = { id: string; role: Role };
const messageSelect = { id: true, sender_role: true, body: true, created_at: true } as const;

function ticketScope(ticketId: string, viewer: Viewer): Prisma.SupportTicketWhereInput {
    return viewer.role === Role.ADMIN ? { id: ticketId } : { id: ticketId, user_id: viewer.id };
}

export async function listSupportConversation(ticketId: string, viewer: Viewer, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new SupportConversationError(400, 'Invalid page size');
    const ticket = await prisma.supportTicket.findFirst({
        where: ticketScope(ticketId, viewer),
        select: { id: true, subject: true, message: true, status: true, created_at: true },
    });
    if (!ticket) throw new SupportConversationError(404, 'Ticket not found');
    if (cursor && !await prisma.supportMessage.findFirst({ where: { id: cursor, ticket_id: ticketId }, select: { id: true } })) {
        throw new SupportConversationError(400, 'Invalid conversation cursor');
    }
    const messages = await prisma.supportMessage.findMany({
        where: { ticket_id: ticketId }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        take: limit + 1, select: messageSelect,
    });
    const page = messages.slice(0, limit);
    return { ticket, messages: page, next_cursor: messages.length > limit ? page[page.length - 1].id : null };
}

export async function postSupportMessage(ticketId: string, viewer: Viewer, body: string, requestKey: string) {
    const text = body.trim();
    requestKey = requestKey.toLowerCase();
    if (!text || text.length > 4000 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestKey)) {
        throw new SupportConversationError(400, 'Invalid message');
    }
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
            createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
                (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
        };
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const conversation = require(path.resolve(__dirname, '../../../../deploy/d1/support-conversation.cjs')) as {
            postD1SupportMessage: (batch: ReturnType<typeof runtime.createTransport>, id: string, actor: Viewer,
                message: string, key: string) => Promise<{ error?: string; message?: object; created?: boolean }>;
        };
        const batch = runtime.createTransport({
            accountId: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: process.env.CLOUDFLARE_DATABASE_ID,
            token: process.env.CLOUDFLARE_D1_TOKEN,
        });
        const result = await conversation.postD1SupportMessage(batch, ticketId, viewer, text, requestKey);
        if (result.error === 'not_found') throw new SupportConversationError(404, 'Ticket not found');
        if (result.error === 'closed') throw new SupportConversationError(409, 'Closed tickets cannot receive replies');
        if (result.error) throw new SupportConversationError(409, 'Request key already used');
        return { message: result.message, created: result.created === true };
    }
    const checkExisting = (entry: { sender_id: string | null; body: string }) => {
        if (entry.sender_id !== viewer.id || entry.body !== text) {
            throw new SupportConversationError(409, 'Request key already used');
        }
    };
    try {
        return await prisma.$transaction(async tx => {
            const ticket = await tx.supportTicket.findFirst({
                where: ticketScope(ticketId, viewer), select: { id: true, status: true },
            });
            if (!ticket) throw new SupportConversationError(404, 'Ticket not found');
            const existing = await tx.supportMessage.findUnique({
                where: { ticket_id_request_key: { ticket_id: ticketId, request_key: requestKey } },
            });
            if (existing) {
                checkExisting(existing);
                return { created: false, message: { id: existing.id, sender_role: existing.sender_role, body: existing.body, created_at: existing.created_at } };
            }
            if (ticket.status === SupportTicketStatus.CLOSED) throw new SupportConversationError(409, 'Closed tickets cannot receive replies');
            const status = viewer.role !== Role.ADMIN && ticket.status === SupportTicketStatus.RESOLVED
                ? SupportTicketStatus.OPEN
                : viewer.role === Role.ADMIN && ticket.status === SupportTicketStatus.OPEN
                    ? SupportTicketStatus.IN_REVIEW : ticket.status;
            await tx.supportTicket.update({
                where: { ...ticketScope(ticketId, viewer), id: ticketId, status: ticket.status },
                data: { status, updated_at: new Date(),
                    ...(status === SupportTicketStatus.OPEN && ticket.status === SupportTicketStatus.RESOLVED ? { closed_at: null } : {}) },
            });
            const message = await tx.supportMessage.create({
                data: { ticket_id: ticketId, sender_id: viewer.id, sender_role: viewer.role, body: text, request_key: requestKey },
                select: messageSelect,
            });
            return { created: true, message };
        });
    } catch (error) {
        if (error instanceof SupportConversationError) throw error;
        // A concurrent retry may have committed the same request.
        const existing = await prisma.supportMessage.findFirst({
            where: { ticket_id: ticketId, request_key: requestKey, ticket: ticketScope(ticketId, viewer) },
        });
        if (existing) {
            checkExisting(existing);
            return { created: false, message: { id: existing.id, sender_role: existing.sender_role, body: existing.body, created_at: existing.created_at } };
        }
        if ((error instanceof Prisma.PrismaClientKnownRequestError && ['P2025', 'P2002'].includes(error.code)) ||
            (error instanceof Error && error.message.includes('D1 concurrent update'))) {
            throw new SupportConversationError(409, 'Ticket changed. Refresh and retry.');
        }
        throw error;
    }
}
