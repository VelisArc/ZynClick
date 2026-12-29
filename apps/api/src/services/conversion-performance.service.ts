import { Prisma, type PrismaClient } from '@prisma/client';
import prisma from '../lib/prisma';
import { ConversionError } from './conversion-attribution.service';
import { dayExpression, timeRange } from '../lib/database-time-sql';

type Bucket = {
    date: string;
    impressions: number;
    clicks: number;
    conversions: number;
    convertedClicks: number;
    spendMinor: number;
    valueMinor: number;
};

const round = (n: number) => Number(n.toFixed(4));
const empty = (date: string): Bucket => ({
    date, impressions: 0, clicks: 0, conversions: 0, convertedClicks: 0, spendMinor: 0, valueMinor: 0,
});

export function conversionPerformanceWindow(days: number, now: Date) {
    if (!Number.isInteger(days) || days < 1 || days > 90 || !Number.isFinite(now.getTime())) {
        throw new RangeError('Invalid conversion performance window');
    }
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
    return { start, end: now };
}

export function summarizeConversionPerformance(buckets: Bucket[]) {
    const metrics = (b: Bucket) => ({
        ...b,
        conversionRatePercent: b.clicks ? round(b.convertedClicks / b.clicks * 100) : null,
        costPerConversionMinor: b.conversions ? round(b.spendMinor / b.conversions) : null,
        returnOnAdSpend: b.spendMinor ? round(b.valueMinor / b.spendMinor) : null,
    });
    const total = buckets.reduce((a, b) => ({
        date: 'total', impressions: a.impressions + b.impressions, clicks: a.clicks + b.clicks,
        conversions: a.conversions + b.conversions, convertedClicks: a.convertedClicks + b.convertedClicks,
        spendMinor: a.spendMinor + b.spendMinor, valueMinor: a.valueMinor + b.valueMinor,
    }), empty('total'));
    return { totals: metrics(total), daily: buckets.map(metrics) };
}

/** Attribute results to the day of the originating click, using conversions received before the cutoff. */
export async function getConversionPerformance(ownerId: string, campaignId: string, days: number,
    now = new Date(), db: PrismaClient = prisma) {
    const { start, end } = conversionPerformanceWindow(days, now);
    const campaign = await db.campaign.findFirst({
        where: { id: campaignId, advertiser_id: ownerId }, select: { id: true, title: true },
    });
    if (!campaign) throw new ConversionError(404, 'Campaign not found');
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    type EventRow = { day: string; count: number | bigint; spend: number | null };
    type ConversionRow = { day: string; count: number | bigint; clicks: number | bigint; value: number | bigint | null };
    const eventQuery = (table: 'impressions' | 'clicks') => {
        const column = Prisma.raw('e.created_at');
        return db.$queryRaw<EventRow[]>(Prisma.sql`
            SELECT ${dayExpression(column, d1)} AS day, COUNT(*) AS count, SUM(e.billed_amount) AS spend
            FROM ${Prisma.raw(table)} e WHERE e.campaign_id = ${campaignId}
              AND ${timeRange(column, start, end, d1)} GROUP BY 1`);
    };
    const clickTime = Prisma.raw('c.created_at');
    const [impressions, clicks, conversions] = await Promise.all([
        eventQuery('impressions'), eventQuery('clicks'),
        db.$queryRaw<ConversionRow[]>(Prisma.sql`
            SELECT ${dayExpression(clickTime, d1)} AS day, COUNT(*) AS count,
                COUNT(DISTINCT c.id) AS clicks, SUM(v.value_minor) AS value
            FROM conversions v JOIN clicks c ON c.id = v.click_id AND c.campaign_id = v.campaign_id
            WHERE v.campaign_id = ${campaignId} AND ${timeRange(clickTime, start, end, d1)}
              AND ${timeRange(Prisma.raw('v.created_at'), null, end, d1)} GROUP BY 1`),
    ]);
    const buckets = new Map<string, Bucket>();
    for (let i = 0; i < days; i++) {
        const date = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
        buckets.set(date, empty(date));
    }
    for (const [rows, kind] of [[impressions, 'impressions'], [clicks, 'clicks']] as const) {
        for (const row of rows) {
            const bucket = buckets.get(row.day);
            if (bucket) {
                bucket[kind] = Number(row.count);
                bucket.spendMinor += Number(row.spend ?? 0) * 100;
            }
        }
    }
    for (const bucket of buckets.values()) bucket.spendMinor = Math.round(bucket.spendMinor);
    for (const row of conversions) {
        const bucket = buckets.get(row.day);
        if (bucket) {
            bucket.conversions = Number(row.count);
            bucket.convertedClicks = Number(row.clicks);
            bucket.valueMinor = Number(row.value ?? 0);
        }
    }
    return { campaign, period: { days, start: start.toISOString(), end: end.toISOString(), timezone: 'UTC' },
        ...summarizeConversionPerformance([...buckets.values()]) };
}

export function conversionPerformanceCsv(report: Awaited<ReturnType<typeof getConversionPerformance>>) {
    const columns = ['date', 'impressions', 'clicks', 'conversions', 'convertedClicks', 'spendMinor',
        'valueMinor', 'conversionRatePercent', 'costPerConversionMinor', 'returnOnAdSpend'] as const;
    return [columns.join(','), ...report.daily.map(row => columns.map(key => row[key] ?? '').join(','))].join('\n');
}
