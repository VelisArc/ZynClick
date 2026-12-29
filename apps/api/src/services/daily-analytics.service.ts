import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { calculateCTR } from '../utils/helpers';

type DailyCount = { day: string; total: bigint | number | string };

export function utcDayRange(days: number, now = new Date()) {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const start = new Date(end.getTime() - days * 86400000);
    return { start, end };
}

export async function readDailyCampaignCounts(campaignId: string, days: number, now = new Date()) {
    const { start, end } = utcDayRange(days, now);
    const isD1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    // Both providers store Prisma DateTime values in UTC. D1 may contain legacy
    // ISO strings alongside millisecond timestamps.
    const dayExpression = Prisma.raw(isD1
        ? "CASE WHEN typeof(created_at) IN ('integer', 'real') THEN strftime('%Y-%m-%d', created_at / 1000.0, 'unixepoch') ELSE substr(created_at, 1, 10) END"
        : "to_char(created_at, 'YYYY-MM-DD')");
    const timeFilter = isD1
        ? Prisma.sql`${dayExpression} >= ${start.toISOString().slice(0, 10)} AND ${dayExpression} < ${end.toISOString().slice(0, 10)}`
        : Prisma.sql`created_at >= ${start} AND created_at < ${end}`;
    const readCounts = (table: 'impressions' | 'clicks') => prisma.$queryRaw<DailyCount[]>(Prisma.sql`
        SELECT ${dayExpression} AS day, COUNT(*) AS total
        FROM ${Prisma.raw(table)}
        WHERE campaign_id = ${campaignId} AND ${timeFilter}
        GROUP BY ${dayExpression}
    `);
    const [impressions, clicks] = await Promise.all([readCounts('impressions'), readCounts('clicks')]);
    const rows = new Map<string, { impressions: number; clicks: number }>();
    for (let i = 0; i < days; i++) {
        rows.set(new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10), { impressions: 0, clicks: 0 });
    }
    for (const row of impressions) {
        const entry = rows.get(row.day);
        if (entry) entry.impressions = Number(row.total);
    }
    for (const row of clicks) {
        const entry = rows.get(row.day);
        if (entry) entry.clicks = Number(row.total);
    }
    return Array.from(rows, ([date, counts]) => ({
        date, ...counts, ctr: calculateCTR(counts.clicks, counts.impressions),
    }));
}
