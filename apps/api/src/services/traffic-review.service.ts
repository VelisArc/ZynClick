import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { getTrafficQualityReport } from './traffic-quality.service';

export const REVIEW_STATUSES = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
export type ReviewStatus = typeof REVIEW_STATUSES[number];
export class TrafficReviewError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}

export function canTransitionReview(from: ReviewStatus, to: ReviewStatus): boolean {
    const transitions: Record<ReviewStatus, ReviewStatus[]> = {
        OPEN: ['IN_REVIEW', 'DISMISSED'],
        IN_REVIEW: ['OPEN', 'RESOLVED', 'DISMISSED'],
        RESOLVED: ['IN_REVIEW'],
        DISMISSED: ['IN_REVIEW'],
    };
    return transitions[from]?.includes(to) ?? false;
}

const caseFields = {
    id: true, campaign_id: true, status: true, version: true, snapshot: true, opened_by: true,
    updated_by: true, created_at: true, updated_at: true,
} as const;
let evidenceInFlight = false;

async function evidence(campaignId: string, days: number) {
    if (evidenceInFlight) throw new TrafficReviewError(429, 'A traffic evidence review is already running');
    evidenceInFlight = true;
    try {
        if (!await prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true } })) {
            throw new TrafficReviewError(404, 'Campaign not found');
        }
        const report = await getTrafficQualityReport(days, 1, campaignId);
        return { period: report.period, thresholds: report.thresholds, flagged: report.rows.length > 0,
            signal: report.rows[0] ?? null };
    } finally { evidenceInFlight = false; }
}

/** Execute the case mutation and its history entry in one database transaction. */
async function atomicStatements(statements: Prisma.Sql[]): Promise<Array<Array<{ id: string }>>> {
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
            createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
                (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<{ id: string }>>>;
        };
        return runtime.createTransport({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
            databaseId: process.env.CLOUDFLARE_DATABASE_ID, token: process.env.CLOUDFLARE_D1_TOKEN })(
            statements.map(s => ({ sql: s.sql, params: s.values.map(v => v instanceof Date ? v.toISOString() : v) }))
        );
    }
    return prisma.$transaction(async tx => {
        const results: Array<Array<{ id: string }>> = [];
        for (const statement of statements) results.push(await tx.$queryRaw<Array<{ id: string }>>(statement));
        return results;
    });
}

function presentCase<T extends { snapshot: string }>(row: T) {
    return { ...row, snapshot: JSON.parse(row.snapshot) as unknown };
}
function requireNote(note: string) {
    const text = note.trim();
    if (text.length < 8 || text.length > 2000) throw new TrafficReviewError(400, 'A note of 8–2000 characters is required');
    return text;
}

export async function openTrafficReview(campaignId: string, days: number, actor: string, note: string) {
    const text = requireNote(note);
    const snapshot = await evidence(campaignId, days);
    if (!snapshot.flagged) throw new TrafficReviewError(409, 'Campaign has no flagged signals in this window');
    const id = randomUUID(), event = randomUUID(), now = new Date(), data = JSON.stringify(snapshot);
    const [created] = await atomicStatements([
        Prisma.sql`INSERT INTO traffic_quality_cases
          (id, campaign_id, status, version, snapshot, opened_by, updated_by, last_event_id, created_at, updated_at)
          VALUES (${id}, ${campaignId}, 'OPEN', 1, ${data}, ${actor}, ${actor}, ${event}, ${now}, ${now})
          ON CONFLICT(campaign_id) DO NOTHING RETURNING id`,
        Prisma.sql`INSERT INTO traffic_quality_events (id, case_id, version, status, note, snapshot, actor_id, created_at)
          SELECT ${event}, id, version, status, ${text}, snapshot, ${actor}, ${now}
          FROM traffic_quality_cases WHERE id = ${id} AND last_event_id = ${event} RETURNING id`,
    ]);
    if (!created.length) throw new TrafficReviewError(409, 'A review case already exists for this campaign');
    return { id, version: 1, status: 'OPEN' as const };
}

export async function updateTrafficReview(id: string, actor: string, input: {
    expectedVersion: number; status?: ReviewStatus; refreshDays?: number; note: string;
}) {
    const note = requireNote(input.note);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw new TrafficReviewError(400, 'Invalid case version');
    }
    const current = await prisma.trafficQualityCase.findUnique({ where: { id }, select: caseFields });
    if (!current) throw new TrafficReviewError(404, 'Review case not found');
    if (current.version !== input.expectedVersion) throw new TrafficReviewError(409, 'Case changed. Refresh and retry.');
    const from = current.status as ReviewStatus;
    const status = input.status ?? from;
    if (status !== from && !canTransitionReview(from, status)) throw new TrafficReviewError(409, 'Invalid review transition');
    if (status === from && input.refreshDays === undefined) throw new TrafficReviewError(400, 'No change requested');
    const snapshot = input.refreshDays === undefined ? current.snapshot : JSON.stringify(await evidence(current.campaign_id, input.refreshDays));
    const event = randomUUID(), now = new Date();
    const [changed] = await atomicStatements([
        Prisma.sql`UPDATE traffic_quality_cases SET status = ${status}, version = version + 1, snapshot = ${snapshot},
          updated_by = ${actor}, last_event_id = ${event}, updated_at = ${now}
          WHERE id = ${id} AND version = ${input.expectedVersion} RETURNING id`,
        Prisma.sql`INSERT INTO traffic_quality_events (id, case_id, version, status, note, snapshot, actor_id, created_at)
          SELECT ${event}, id, version, status, ${note}, snapshot, ${actor}, ${now}
          FROM traffic_quality_cases WHERE id = ${id} AND last_event_id = ${event} RETURNING id`,
    ]);
    if (!changed.length) throw new TrafficReviewError(409, 'Case changed. Refresh and retry.');
    return { id, version: input.expectedVersion + 1, status };
}

export async function listTrafficReviews(limit: number, after?: string, status?: ReviewStatus, campaignId?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TrafficReviewError(400, 'Invalid page size');
    const rows = await prisma.trafficQualityCase.findMany({
        where: { ...(after ? { id: { gt: after } } : {}), ...(status ? { status } : {}),
            ...(campaignId ? { campaign_id: campaignId } : {}) },
        orderBy: { id: 'asc' }, take: limit + 1,
        select: { ...caseFields, campaign: { select: { title: true } } },
    });
    const items = rows.slice(0, limit).map(presentCase);
    return { items, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}

export async function getTrafficReview(id: string, limit: number, beforeVersion?: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (beforeVersion !== undefined && (!Number.isSafeInteger(beforeVersion) || beforeVersion < 1))) {
        throw new TrafficReviewError(400, 'Invalid history page');
    }
    const review = await prisma.trafficQualityCase.findUnique({
        where: { id }, select: { ...caseFields, campaign: { select: { title: true } } },
    });
    if (!review) throw new TrafficReviewError(404, 'Review case not found');
    const events = await prisma.trafficQualityEvent.findMany({
        where: { case_id: id, ...(beforeVersion ? { version: { lt: beforeVersion } } : {}) },
        orderBy: { version: 'desc' }, take: limit + 1,
    });
    const page = events.slice(0, limit);
    return { review: presentCase(review), events: page.map(presentCase),
        next_before_version: events.length > limit ? page[page.length - 1].version : null };
}
