import { randomUUID } from 'node:crypto';
import path from 'node:path';
import prisma from '../lib/prisma';
import { CONVERSION_WINDOW_MS, ConversionInput, conversionBatchSchema, conversionInputSchema } from '../lib/conversion-attribution';
import { attributionWindow, AttributionEvent, summarizeAttribution } from '../lib/attribution-report';
import { Prisma } from '@prisma/client';

export class ConversionError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}

export async function setConversionTracking(ownerId: string, campaignId: string, enabled: boolean, now = new Date()) {
    const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: ownerId },
        select: { id: true, conversion_tracking_since: true },
    });
    if (!campaign) throw new ConversionError(404, 'Campaign not found');
    await prisma.campaign.updateMany({
        where: { id: campaignId, advertiser_id: ownerId,
            conversion_tracking_since: enabled ? null : { not: null } },
        data: { conversion_tracking_since: enabled ? now : null },
    });
    const updated = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: ownerId },
        select: { id: true, conversion_tracking_since: true },
    });
    if (!updated) throw new ConversionError(404, 'Campaign not found');
    return updated;
}

type ConversionRow = { id: string; click_id: string; external_id: string; value_minor: number; created_at: Date | string };
type BatchEntry = ConversionInput & { id: string };
type BatchConversion = ConversionRow & { campaign_id: string };
export type ConversionBatchResult = {
    index: number;
    status: 200 | 201 | 404 | 409 | 422;
    conversion?: ConversionRow;
};

/** Process a bounded batch in input order. Retrying the same IDs is safe after a partial response. */
export async function recordConversionBatch(ownerId: string, raw: ConversionInput[], now = new Date()): Promise<ConversionBatchResult[]> {
    const parsed = conversionBatchSchema.safeParse({ items: raw });
    if (!parsed.success) throw new ConversionError(400, 'Invalid conversion batch');
    const entries: BatchEntry[] = parsed.data.items.map(item => ({ ...item, id: randomUUID() }));
    const cutoff = new Date(now.getTime() - CONVERSION_WINDOW_MS);
    let campaigns: Array<{ id: string }>;
    let conversions: BatchConversion[];
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
            createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
                (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
        };
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const adapter = require(path.resolve(__dirname, '../../../../deploy/d1/conversion-attribution.cjs')) as {
            recordD1ConversionBatch: (batch: ReturnType<typeof runtime.createTransport>, owner: string,
                items: BatchEntry[], now: string, cutoff: string) => Promise<{
                    campaigns: Array<{ id: string }>; conversions: BatchConversion[];
                }>;
        };
        const batch = runtime.createTransport({
            accountId: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: process.env.CLOUDFLARE_DATABASE_ID,
            token: process.env.CLOUDFLARE_D1_TOKEN,
        });
        ({ campaigns, conversions } = await adapter.recordD1ConversionBatch(
            batch, ownerId, entries, now.toISOString(), cutoff.toISOString()
        ));
    } else {
        ({ campaigns, conversions } = await prisma.$transaction(async tx => {
            const payload = JSON.stringify(entries);
            await tx.$executeRaw`
                INSERT INTO conversions (id, campaign_id, click_id, external_id, value_minor, created_at)
                SELECT r.item->>'id', c.campaign_id, c.id, r.item->>'externalId',
                    (r.item->>'valueMinor')::integer, ${now}
                FROM jsonb_array_elements(${payload}::jsonb) WITH ORDINALITY AS r(item, ordinal)
                JOIN clicks c ON c.id = (r.item->>'clickId') AND c.campaign_id = (r.item->>'campaignId')
                JOIN campaigns p ON p.id = c.campaign_id
                WHERE p.advertiser_id = ${ownerId} AND p.conversion_tracking_since IS NOT NULL
                  AND c.created_at >= p.conversion_tracking_since AND c.created_at >= ${cutoff} AND c.created_at <= ${now}
                ORDER BY r.ordinal
                ON CONFLICT (campaign_id, external_id) DO NOTHING`;
            const campaigns = await tx.campaign.findMany({
                where: { advertiser_id: ownerId, id: { in: entries.map(item => item.campaignId) } }, select: { id: true },
            });
            const conversions = await tx.conversion.findMany({
                where: { campaign: { advertiser_id: ownerId },
                    OR: entries.map(item => ({ campaign_id: item.campaignId, external_id: item.externalId })) },
                select: { id: true, campaign_id: true, click_id: true, external_id: true, value_minor: true, created_at: true },
            });
            return { campaigns, conversions };
        }));
    }
    const owned = new Set(campaigns.map(campaign => campaign.id));
    const byKey = new Map(conversions.map(row => [JSON.stringify([row.campaign_id, row.external_id]), row]));
    return entries.map((entry, index): ConversionBatchResult => {
        if (!owned.has(entry.campaignId)) return { index, status: 404 };
        const row = byKey.get(JSON.stringify([entry.campaignId, entry.externalId]));
        if (!row) return { index, status: 422 };
        if (row.click_id !== entry.clickId || row.value_minor !== entry.valueMinor) return { index, status: 409 };
        const { id, click_id, external_id, value_minor, created_at } = row;
        return { index, status: id === entry.id ? 201 : 200, conversion: { id, click_id, external_id, value_minor, created_at } };
    });
}

export async function recordConversion(ownerId: string, raw: ConversionInput, now = new Date()) {
    const parsed = conversionInputSchema.safeParse(raw);
    if (!parsed.success) throw new ConversionError(400, 'Invalid conversion');
    const input = parsed.data;
    const cutoff = new Date(now.getTime() - CONVERSION_WINDOW_MS);
    let owned: boolean;
    let created: boolean;
    let conversion: ConversionRow | null;
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
            createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
                (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
        };
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const adapter = require(path.resolve(__dirname, '../../../../deploy/d1/conversion-attribution.cjs')) as {
            recordD1Conversion: (batch: ReturnType<typeof runtime.createTransport>, owner: string,
                input: ConversionInput, now: string, cutoff: string) =>
                Promise<{ owned: boolean; created: boolean; conversion: ConversionRow | null }>;
        };
        const batch = runtime.createTransport({
            accountId: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: process.env.CLOUDFLARE_DATABASE_ID,
            token: process.env.CLOUDFLARE_D1_TOKEN,
        });
        ({ owned, created, conversion } = await adapter.recordD1Conversion(batch, ownerId, input, now.toISOString(), cutoff.toISOString()));
    } else {
        // The guarded insert checks ownership, opt-in and the click window in one statement.
        const id = randomUUID();
        const count = await prisma.$executeRaw`
            INSERT INTO conversions (id, campaign_id, click_id, external_id, value_minor, created_at)
            SELECT ${id}, c.campaign_id, c.id, ${input.externalId}, ${input.valueMinor}, ${now}
            FROM clicks c JOIN campaigns p ON p.id = c.campaign_id
            WHERE p.id = ${input.campaignId} AND p.advertiser_id = ${ownerId} AND c.id = ${input.clickId}
              AND p.conversion_tracking_since IS NOT NULL AND c.created_at >= p.conversion_tracking_since
              AND c.created_at >= ${cutoff} AND c.created_at <= ${now}
            ON CONFLICT (campaign_id, external_id) DO NOTHING`;
        const campaign = await prisma.campaign.findFirst({
            where: { id: input.campaignId, advertiser_id: ownerId }, select: { id: true },
        });
        owned = Boolean(campaign);
        created = count === 1;
        conversion = await prisma.conversion.findFirst({
            where: { campaign_id: input.campaignId, external_id: input.externalId, campaign: { advertiser_id: ownerId } },
            select: { id: true, click_id: true, external_id: true, value_minor: true, created_at: true },
        });
    }
    if (!owned) throw new ConversionError(404, 'Campaign not found');
    if (!conversion) throw new ConversionError(422, 'Click is unavailable or outside the attribution window');
    if (conversion.click_id !== input.clickId || conversion.value_minor !== input.valueMinor) {
        throw new ConversionError(409, 'External conversion ID already used with different data');
    }
    return { created, conversion };
}

export async function getCampaignConversions(ownerId: string, campaignId: string, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ConversionError(400, 'Invalid page size');
    const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: ownerId },
        select: { id: true, conversion_tracking_since: true },
    });
    if (!campaign) throw new ConversionError(404, 'Campaign not found');
    const scope = { campaign_id: campaignId, campaign: { advertiser_id: ownerId } };
    if (cursor && !await prisma.conversion.findFirst({ where: { ...scope, id: cursor }, select: { id: true } })) {
        throw new ConversionError(400, 'Invalid conversion cursor');
    }
    const [rows, totals] = await Promise.all([
        prisma.conversion.findMany({
            where: scope, orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: limit + 1,
            select: { id: true, click_id: true, external_id: true, value_minor: true, created_at: true },
        }),
        prisma.conversion.aggregate({ where: scope, _count: { _all: true }, _sum: { value_minor: true } }),
    ]);
    const items = rows.slice(0, limit);
    return { campaign, currency: 'INR', count: totals._count._all, value_minor: totals._sum.value_minor ?? 0,
        items, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}

/** Event-time reporting over completed UTC days. Spend includes both billed event types. */
export async function getCampaignAttributionReport(ownerId: string, campaignId: string, days: number, now = new Date()) {
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new ConversionError(400, 'Invalid report window');
    const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: ownerId },
        select: { id: true, conversion_tracking_since: true },
    });
    if (!campaign) throw new ConversionError(404, 'Campaign not found');
    const { start, end, dates } = attributionWindow(days, now);
    const isD1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const day = isD1
        ? Prisma.sql`CASE WHEN typeof(e.created_at) IN ('integer', 'real') OR
            (typeof(e.created_at) = 'text' AND e.created_at NOT GLOB '*[^0-9eE.+-]*'
              AND CAST(e.created_at AS REAL) BETWEEN 100000000000 AND 999999999999999)
            THEN date(CAST(e.created_at AS REAL) / 1000.0, 'unixepoch') ELSE date(e.created_at) END`
        : Prisma.sql`to_char(e.created_at, 'YYYY-MM-DD')`;
    const range = isD1
        ? Prisma.sql`${day} >= ${dates[0]} AND ${day} < ${end.toISOString().slice(0, 10)}`
        : Prisma.sql`e.created_at >= ${start} AND e.created_at < ${end}`;
    type Row = { day: string; kind: AttributionEvent['kind']; total: number | bigint | string; amount: number | bigint | string | null };
    const rows = await Promise.all(([
        ['impressions', 'impression', 'billed_amount'],
        ['clicks', 'click', 'billed_amount'],
        ['conversions', 'conversion', 'value_minor'],
    ] as const).map(([table, kind, amount]) => prisma.$queryRaw<Row[]>(Prisma.sql`
        SELECT ${day} AS day, ${kind} AS kind, COUNT(*) AS total, SUM(e.${Prisma.raw(amount)}) AS amount
        FROM ${Prisma.raw(table)} e JOIN campaigns c ON c.id = e.campaign_id
        WHERE e.campaign_id = ${campaignId} AND c.advertiser_id = ${ownerId} AND ${range}
        GROUP BY ${day}
    `)));
    const events = rows.flat().map(row => ({
        day: row.day, kind: row.kind, count: Number(row.total), amount: Number(row.amount ?? 0),
    }));
    return { campaign, currency: 'INR', start: start.toISOString(), endExclusive: end.toISOString(),
        basis: 'event_time_completed_utc_days', ...summarizeAttribution(dates, events) };
}
