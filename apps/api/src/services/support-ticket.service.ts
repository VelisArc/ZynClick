import { Prisma, SupportTicketPriority, SupportTicketStatus } from '@prisma/client';
import prisma from '../lib/prisma';
import { getPagination } from '../utils/helpers';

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
};

type UpdateSupportTicketByAdminInput = {
    status?: SupportTicketStatus;
    priority?: SupportTicketPriority;
    adminNote?: string | null;
    reviewedById: string;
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

export async function listSupportTicketsForUser(userId: string, limit = 24) {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 24)));

    const tickets = await prisma.supportTicket.findMany({
        where: { user_id: userId },
        orderBy: [{ created_at: 'desc' }],
        take: safeLimit,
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

    return { tickets, total: tickets.length };
}

export async function listSupportTicketsForAdmin(params?: ListAdminSupportTicketsParams) {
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

    const [tickets, total] = await Promise.all([
        prisma.supportTicket.findMany({
            where,
            orderBy: [{ status: 'asc' }, { updated_at: 'desc' }],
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
        prisma.supportTicket.count({ where }),
    ]);

    return { tickets, total, page, limit };
}

export async function updateSupportTicketByAdmin(
    ticketId: string,
    input: UpdateSupportTicketByAdminInput
) {
    const existing = await prisma.supportTicket.findUnique({
        where: { id: ticketId },
        select: {
            id: true,
            status: true,
        },
    });

    if (!existing) {
        throw new Error('Support ticket not found');
    }

    const nextStatus = input.status || existing.status;
    const closedAt =
        nextStatus === SupportTicketStatus.CLOSED || nextStatus === SupportTicketStatus.RESOLVED
            ? new Date()
            : null;

    return prisma.supportTicket.update({
        where: { id: ticketId },
        data: {
            status: nextStatus,
            priority: input.priority,
            admin_note: input.adminNote === undefined ? undefined : input.adminNote || null,
            reviewed_by_id: input.reviewedById,
            reviewed_at: new Date(),
            closed_at: closedAt,
        },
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
