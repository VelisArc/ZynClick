import { Prisma, type PrismaClient } from '@prisma/client';
import prisma from '../lib/prisma';
import { timeRange } from '../lib/database-time-sql';

export const TRAFFIC_SIGNAL_THRESHOLDS = {
    repeatedClicksPerSource: 5, minimumImpressionsForCtr: 100, highCtrPercent: 20,
} as const;

export function trafficQualityWindow(days: number, now: Date) {
    if (!Number.isInteger(days) || days < 1 || days > 7 || !Number.isFinite(now.getTime())) {
        throw new RangeError('Invalid traffic quality window');
    }
    return { start: new Date(now.getTime() - days * 86400000), end: now };
}

type SignalRow = {
    id: string; title: string; impressions: number | bigint; clicks: number | bigint;
    repeated_sources: number | bigint; excess_clicks: number | bigint; total_flagged: number | bigint;
};

/** Descriptive review signals. Source addresses are grouped inside SQL and never returned. */
export async function getTrafficQualityReport(days: number, limit: number, campaignId?: string,
    now = new Date(), db: PrismaClient = prisma) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid report limit');
    const { start, end } = trafficQualityWindow(days, now);
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const range = timeRange(Prisma.raw('e.created_at'), start, end, d1);
    const scope = campaignId ? Prisma.sql`AND e.campaign_id = ${campaignId}` : Prisma.empty;
    const t = TRAFFIC_SIGNAL_THRESHOLDS;
    const rows = await db.$queryRaw<SignalRow[]>(Prisma.sql`
        WITH source_counts AS (
            SELECT e.campaign_id, e.ip, COUNT(*) AS n
            FROM clicks e WHERE ${range} ${scope}
            GROUP BY e.campaign_id, e.ip
        ), click_counts AS (
            SELECT campaign_id, SUM(n) AS clicks,
                SUM(CASE WHEN ip IS NOT NULL AND ip <> '' AND n >= ${t.repeatedClicksPerSource} THEN 1 ELSE 0 END) AS repeated_sources,
                SUM(CASE WHEN ip IS NOT NULL AND ip <> '' AND n >= ${t.repeatedClicksPerSource}
                    THEN n - ${t.repeatedClicksPerSource - 1} ELSE 0 END) AS excess_clicks
            FROM source_counts GROUP BY campaign_id
        ), impression_counts AS (
            SELECT e.campaign_id, COUNT(*) AS impressions
            FROM impressions e WHERE ${range} ${scope}
            GROUP BY e.campaign_id
        )
        SELECT c.id, c.title, COALESCE(i.impressions, 0) AS impressions, k.clicks,
            k.repeated_sources, k.excess_clicks, COUNT(*) OVER () AS total_flagged
        FROM click_counts k JOIN campaigns c ON c.id = k.campaign_id
        LEFT JOIN impression_counts i ON i.campaign_id = k.campaign_id
        WHERE k.repeated_sources > 0 OR
            (COALESCE(i.impressions, 0) >= ${t.minimumImpressionsForCtr}
             AND k.clicks * 100.0 >= i.impressions * ${t.highCtrPercent})
        ORDER BY k.excess_clicks DESC, k.clicks DESC, c.id ASC LIMIT ${limit}
    `);
    return {
        period: { start: start.toISOString(), endExclusive: end.toISOString(), days },
        thresholds: t, totalFlagged: Number(rows[0]?.total_flagged ?? 0),
        rows: rows.map(row => {
            const impressions = Number(row.impressions), clicks = Number(row.clicks);
            const repeatedSources = Number(row.repeated_sources), excessClicks = Number(row.excess_clicks);
            const ctrPercent = impressions ? Number((clicks * 100 / impressions).toFixed(2)) : null;
            const signals = [
                ...(repeatedSources > 0 ? ['REPEATED_SOURCE'] : []),
                ...(impressions >= t.minimumImpressionsForCtr && clicks * 100 >= impressions * t.highCtrPercent ? ['HIGH_CTR'] : []),
            ];
            return { campaignId: row.id, title: row.title, impressions, clicks, ctrPercent,
                repeatedSources, excessClicks, signals };
        }),
    };
}

export function trafficQualityCsv(report: Awaited<ReturnType<typeof getTrafficQualityReport>>) {
    const cell = (value: unknown) => {
        let s = String(value ?? '');
        // Prevent spreadsheet applications from interpreting user-controlled text as formulas.
        if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
    };
    return [
        ['campaign_id', 'title', 'impressions', 'clicks', 'ctr_percent', 'repeated_sources', 'excess_clicks', 'signals'],
        ...report.rows.map(r => [r.campaignId, r.title, r.impressions, r.clicks, r.ctrPercent,
            r.repeatedSources, r.excessClicks, r.signals.join('|')]),
    ].map(row => row.map(cell).join(',')).join('\n');
}
