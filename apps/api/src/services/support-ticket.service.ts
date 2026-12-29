import { Prisma, SupportTicketPriority, SupportTicketStatus } from '@prisma/client';
import prisma from '../lib/prisma';
import { getPagination } from '../utils/helpers';
import { decodeTicketHistoryCursor, encodeTicketHistoryCursor } from '../utils/ticket-history-cursor';
import { SlaFilter, supportSla, supportSlaWhere } from './support-sla.service';

type CreateSupportTicketInput = {
    userId: string;
    subject: string;
    category: string;
    message: string;
    priority?: SupportTicketPriority;
    attachmentUrl?: string | null;
    attachmentKind?: string | null;
    attachmentName?: string | null;
    attachmentSize?: number | null;
    metadata?: Prisma.InputJsonValue;
};

type ListAdminSupportTicketsParams = {
    page?: number;
    limit?: number;
    status?: SupportTicketStatus;
    priority?: SupportTicketPriority;
    hasAttachment?: boolean;
    search?: string;
    sla?: SlaFilter;
};

type UpdateSupportTicketByAdminInput = {
    status?: SupportTicketStatus;
    priority?: SupportTicketPriority;
    adminNote?: string | null;
    reviewedById: string;
    expectedUpdatedAt?: string;
};

function normalizeCategory(value: string | null | undefined): string {
    const normalized = String(value || 'GENERAL')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_ -]+/g, '')
        .replace(/\s+/g, '_')
        .slice(0, 48);

    return normalized || 'GENERAL';
}

function normalizeAttachmentKind(value: string | null | undefined): string | null {
    const normalized = String(value || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_ -]+/g, '')
        .replace(/\s+/g, '_')
        .slice(0, 24);

    return normalized || null;
}

function normalizeAttachmentName(value: string | null | undefined): string | null {
    const normalized = String(value || '').trim().slice(0, 180);
    return normalized || null;
}

export async function createSupportTicket(input: CreateSupportTicketInput) {
    return prisma.supportTicket.create({
        data: {
            user_id: input.userId,
            subject: input.subject.trim(),
            category: normalizeCategory(input.category),
            message: input.message.trim(),
            priority: input.priority || SupportTicketPriority.MEDIUM,
            attachment_url: String(input.attachmentUrl || '').trim() || null,
            attachment_kind: normalizeAttachmentKind(input.attachmentKind),
            attachment_name: normalizeAttachmentName(input.attachmentName),
            attachment_size:
                Number.isFinite(Number(input.attachmentSize)) && Number(input.attachmentSize) > 0
                    ? Math.floor(Number(input.attachmentSize))
                    : null,
            metadata: input.metadata || undefined,
        },
        select: {
            id: true,
            subject: true,
            category: true,
            status: true,
            priority: true,
            attachment_url: true,
            attachment_kind: true,
            attachment_name: true,
            attachment_size: true,
            admin_note: true,
            reviewed_at: true,
            closed_at: true,
            created_at: true,
            updated_at: true,
        },
    });
}

export async function listSupportTicketsForUser(userId: string, limit = 24, rawCursor?: string) {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 24)));
    const cursor = rawCursor ? decodeTicketHistoryCursor(rawCursor) : null;

    const tickets = await prisma.supportTicket.findMany({
        where: {
            user_id: userId,
            ...(cursor ? { OR: [
                { created_at: { lt: cursor.createdAt } },
                { created_at: cursor.createdAt, id: { lt: cursor.id } },
            ] } : {}),
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: safeLimit + 1,
        select: {
            id: true,
            subject: true,
            category: true,
            message: true,
            status: true,
            priority: true,
            attachment_url: true,
            attachment_kind: true,
            attachment_name: true,
            attachment_size: true,
            admin_note: true,
            reviewed_at: true,
            closed_at: true,
            created_at: true,
            updated_at: true,
        },
    });

    const page = tickets.slice(0, safeLimit);
    const last = page[page.length - 1];
    return { tickets: page, total: page.length, next_cursor: tickets.length > safeLimit && last
        ? encodeTicketHistoryCursor(last.created_at, last.id) : null };
}

export async function listSupportTicketsForAdmin(params?: ListAdminSupportTicketsParams) {
    const now = new Date();
    const { skip, take, page, limit } = getPagination(params?.page ?? 1, params?.limit ?? 20);
    const search = String(params?.search || '').trim();
    const where: Prisma.SupportTicketWhereInput = {};

    if (params?.status) {
        where.status = params.status;
    }

    if (params?.priority) {
        where.priority = params.priority;
    }

    if (typeof params?.hasAttachment === 'boolean') {
        where.attachment_url = params.hasAttachment ? { not: null } : null;
    }

    if (search) {
        where.OR = [
            { id: { contains: search, mode: 'insensitive' } },
            { subject: { contains: search, mode: 'insensitive' } },
            { category: { contains: search, mode: 'insensitive' } },
            { message: { contains: search, mode: 'insensitive' } },
            { user: { email: { contains: search, mode: 'insensitive' } } },
            { user: { name: { contains: search, mode: 'insensitive' } } },
        ];
    }

    const filteredWhere: Prisma.SupportTicketWhereInput = params?.sla
        ? { AND: [where, supportSlaWhere(params.sla, now)] } : where;
    const [tickets, total, ...slaCounts] = await Promise.all([
        prisma.supportTicket.findMany({
            where: filteredWhere,
            orderBy: params?.sla ? [{ created_at: 'asc' }, { id: 'asc' }] : [{ status: 'asc' }, { updated_at: 'desc' }],
            skip,
            take,
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        role: true,
                    },
                },
                reviewed_by: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                    },
                },
            },
        }),
        prisma.supportTicket.count({ where: filteredWhere }),
        ...(['overdue', 'due_soon', 'on_track'] as const).map(sla => prisma.supportTicket.count({ where: supportSlaWhere(sla, now) })),
    ]);

    return { tickets: tickets.map(ticket => ({ ...ticket, sla: supportSla(ticket, now) })), total, page, limit,
        sla_summary: { overdue: slaCounts[0], due_soon: slaCounts[1], on_track: slaCounts[2], as_of: now.toISOString() } };
}

export class SupportTicketConflictError extends Error {}
export class SupportTicketNotFoundError extends Error {}

export async function updateSupportTicketByAdmin(
    ticketId: string,
    input: UpdateSupportTicketByAdminInput
) {
    return prisma.$transaction(async tx => {
        const existing = await tx.supportTicket.findUnique({ where: { id: ticketId } });
        if (!existing) throw new SupportTicketNotFoundError('Support ticket not found');
        if (input.expectedUpdatedAt && new Date(input.expectedUpdatedAt).getTime() !== existing.updated_at.getTime()) {
            throw new SupportTicketConflictError('This ticket changed. Reload it before saving.');
        }
        const nextStatus = input.status || existing.status;
        const terminal = nextStatus === SupportTicketStatus.CLOSED || nextStatus === SupportTicketStatus.RESOLVED;
        const now = new Date();
        // Ensure the version changes even if two writes land in the same millisecond.
        const updatedAt = new Date(Math.max(now.getTime(), existing.updated_at.getTime() + 1));
        const result = await tx.supportTicket.updateMany({
            where: { id: ticketId, updated_at: existing.updated_at },
            data: {
                status: nextStatus, priority: input.priority,
                admin_note: input.adminNote === undefined ? undefined : input.adminNote || null,
                reviewed_by_id: input.reviewedById, reviewed_at: now, updated_at: updatedAt,
                closed_at: terminal ? existing.closed_at || now : null,
            },
        });
        if (result.count !== 1) throw new SupportTicketConflictError('This ticket changed. Reload it before saving.');
        return tx.supportTicket.findUniqueOrThrow({
            where: { id: ticketId },
            include: {
                user: { select: { id: true, name: true, email: true, role: true } },
                reviewed_by: { select: { id: true, name: true, email: true } },
            },
        });
    }).catch((error: unknown) => {
        if (error instanceof Error && /ZYNCLICK_CONCURRENT_UPDATE|D1 concurrent update/i.test(error.message)) {
            throw new SupportTicketConflictError('This ticket changed. Reload it before saving.');
        }
        throw error;
    });
}

export async function bulkDeleteSupportTickets(ids: string[]) {
    const uniqueIds = Array.from(new Set(ids.map((id) => String(id || '').trim()).filter(Boolean)));
    if (!uniqueIds.length) {
        return { count: 0 };
    }

    const result = await prisma.supportTicket.deleteMany({
        where: {
            id: {
                in: uniqueIds,
            },
        },
    });

    return { count: result.count };
}
