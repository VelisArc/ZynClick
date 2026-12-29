import { Prisma, Role } from '@prisma/client';
import prisma from '../lib/prisma';
import { z } from 'zod';

const cursorSchema = z.object({ at: z.string().datetime(), id: z.string().min(1).max(128), until: z.string().datetime() });

export function decodeAuditCursor(value: string) {
    if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid audit cursor');
    try {
        return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    } catch { throw new Error('Invalid audit cursor'); }
}

export function encodeAuditCursor(at: Date, id: string, until: Date) {
    return Buffer.from(JSON.stringify({ at: at.toISOString(), id, until: until.toISOString() })).toString('base64url');
}

export interface AuditSearchOptions {
    limit: number;
    cursor?: string;
    action?: string;
    actions?: readonly string[];
    entityType?: string;
    entityId?: string;
    actorId?: string;
    from?: string;
    to?: string;
}

export async function searchAuditLogs(options: AuditSearchOptions, now = new Date()) {
    const cursor = options.cursor ? decodeAuditCursor(options.cursor) : null;
    const until = new Date(Math.min(cursor ? Date.parse(cursor.until) : options.to ? Date.parse(options.to) : now.getTime(), now.getTime()));
    const from = options.from ? new Date(options.from) : undefined;
    if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100 ||
        !Number.isFinite(until.getTime()) || (from && (!Number.isFinite(from.getTime()) || from > until))) {
        throw new Error('Invalid audit search range');
    }
    const where: Prisma.AuditLogWhereInput = {
        ...(options.actions ? { action: { in: [...options.actions] } } : options.action ? { action: options.action } : {}),
        ...(options.entityType ? { entity_type: options.entityType } : {}),
        ...(options.entityId ? { entity_id: options.entityId } : {}),
        ...(options.actorId ? { actor_user_id: options.actorId } : {}),
        created_at: { ...(from ? { gte: from } : {}), lte: until },
        ...(cursor ? { OR: [{ created_at: { lt: new Date(cursor.at) } },
            { created_at: new Date(cursor.at), id: { lt: cursor.id } }] } : {}),
    };
    const logs = await prisma.auditLog.findMany({ where, orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: options.limit + 1, select: { id: true, actor_user_id: true, actor_role: true,
            action: true, entity_type: true, entity_id: true, created_at: true } });
    const hasMore = logs.length > options.limit;
    const rows = logs.slice(0, options.limit);
    const last = rows[rows.length - 1];
    return { rows, until: until.toISOString(), next_cursor: hasMore && last ? encodeAuditCursor(last.created_at, last.id, until) : null };
}

export function campaignHistoryEntry(row: { action: string; actor_role: Role | null; created_at: Date }) {
    return { action: row.action, actor_role: row.actor_role, created_at: row.created_at };
}

/** Advertiser-visible activity excludes actor identifiers, network data and audit metadata. */
export async function getCampaignHistory(campaignId: string, advertiserId: string, limit: number, cursor?: string) {
    const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: advertiserId },
        select: { id: true },
    });
    if (!campaign) return null;
    const result = await searchAuditLogs({ limit, cursor, entityType: 'campaign', entityId: campaignId });
    return {
        rows: result.rows.map(campaignHistoryEntry),
        until: result.until,
        next_cursor: result.next_cursor,
    };
}
