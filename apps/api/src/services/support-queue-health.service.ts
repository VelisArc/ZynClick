import { Prisma, SupportTicketPriority, SupportTicketStatus } from '@prisma/client';
import prisma from '../lib/prisma';

const OPEN_STATUSES = [SupportTicketStatus.OPEN, SupportTicketStatus.IN_REVIEW];
const DEFAULT_TARGETS: Record<SupportTicketPriority, number> = {
    LOW: 10080, MEDIUM: 2880, HIGH: 240, URGENT: 60,
};

export function supportTargetMinutes(priority: SupportTicketPriority): number {
    const configured = Number(process.env[`SUPPORT_TARGET_${priority}_MINUTES`]);
    return Number.isSafeInteger(configured) && configured >= 5 && configured <= 43200
        ? configured : DEFAULT_TARGETS[priority];
}

function dueBefore(priority: SupportTicketPriority, asOf: Date): Date {
    return new Date(asOf.getTime() - supportTargetMinutes(priority) * 60000);
}

/** Operational resolution targets for open tickets, measured from creation. */
export async function getSupportQueueHealth(asOf = new Date()) {
    const priorities = await Promise.all(Object.values(SupportTicketPriority).map(async priority => {
        const base = { priority, status: { in: OPEN_STATUSES } };
        const [open, overdue, oldest] = await Promise.all([
            prisma.supportTicket.count({ where: base }),
            prisma.supportTicket.count({ where: { ...base, created_at: { lte: dueBefore(priority, asOf) } } }),
            prisma.supportTicket.findFirst({
                where: base, orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
                select: { id: true, created_at: true },
            }),
        ]);
        return {
            priority, target_minutes: supportTargetMinutes(priority), open, overdue,
            oldest: oldest ? {
                id: oldest.id, created_at: oldest.created_at,
                due_at: new Date(oldest.created_at.getTime() + supportTargetMinutes(priority) * 60000),
            } : null,
        };
    }));
    return {
        as_of: asOf, open: priorities.reduce((n, p) => n + p.open, 0),
        overdue: priorities.reduce((n, p) => n + p.overdue, 0), priorities,
    };
}

export class InvalidSupportCursorError extends Error {}

type TriageCursor = { asOf: number; createdAt: number; id: string; priority: SupportTicketPriority | null };
function decodeCursor(raw: string, priority?: SupportTicketPriority): TriageCursor {
    try {
        const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as TriageCursor;
        const now = Date.now();
        if (!Number.isSafeInteger(value.asOf) || !Number.isSafeInteger(value.createdAt) ||
            value.asOf > now || now - value.asOf > 86400000 || value.createdAt > value.asOf ||
            value.createdAt < 0 || typeof value.id !== 'string' || !value.id || value.id.length > 128 ||
            value.priority !== (priority || null)) throw new Error();
        return value;
    } catch { throw new InvalidSupportCursorError('Invalid or expired triage cursor'); }
}

/** Stable keyset pagination for overdue tickets, including when prior rows are closed. */
export async function listOverdueSupportTickets(params: {
    priority?: SupportTicketPriority; cursor?: string; limit: number;
}) {
    const cursor = params.cursor ? decodeCursor(params.cursor, params.priority) : null;
    const asOf = cursor ? new Date(cursor.asOf) : new Date();
    const priorities = params.priority ? [params.priority] : Object.values(SupportTicketPriority);
    const where: Prisma.SupportTicketWhereInput = {
        status: { in: OPEN_STATUSES },
        AND: [
            { OR: priorities.map(priority => ({ priority, created_at: { lte: dueBefore(priority, asOf) } })) },
            ...(cursor ? [{ OR: [
                { created_at: { gt: new Date(cursor.createdAt) } },
                { created_at: new Date(cursor.createdAt), id: { gt: cursor.id } },
            ] }] : []),
        ],
    };
    const limit = Math.max(1, Math.min(100, Math.floor(params.limit)));
    const rows = await prisma.supportTicket.findMany({
        where, orderBy: [{ created_at: 'asc' }, { id: 'asc' }], take: limit + 1,
        include: {
            user: { select: { id: true, name: true, email: true, role: true } },
            reviewed_by: { select: { id: true, name: true, email: true } },
        },
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
        as_of: asOf,
        tickets: page.map(row => {
            const dueAt = new Date(row.created_at.getTime() + supportTargetMinutes(row.priority) * 60000);
            return { ...row, due_at: dueAt,
                overdue_minutes: Math.max(0, Math.floor((asOf.getTime() - dueAt.getTime()) / 60000)) };
        }),
        next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify({
            asOf: asOf.getTime(), createdAt: last.created_at.getTime(), id: last.id,
            priority: params.priority || null,
        })).toString('base64url') : null,
    };
}
