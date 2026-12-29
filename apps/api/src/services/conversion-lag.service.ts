import { Prisma } from '@prisma/client';
import { epochMilliseconds, timeRange } from '../lib/database-time-sql';
import { targetedQuery } from '../lib/targeted-query';
import { ConversionError } from './conversion-attribution.service';
import { conversionPerformanceWindow } from './conversion-performance.service';

export const lagBands = [
    { id: 'UNDER_1H', minMs: 0, maxMs: 3600000 },
    { id: '1H_TO_1D', minMs: 3600000, maxMs: 86400000 },
    { id: '1D_TO_7D', minMs: 86400000, maxMs: 604800000 },
    { id: '7D_TO_30D', minMs: 604800000, maxMs: 2592000000 },
    { id: '30D_PLUS', minMs: 2592000000, maxMs: null },
] as const;

type LagAggregate = { band: string; events: number | bigint; value: number | bigint | null; duration: number | bigint | null };

/** Quantiles are intervals, since the report aggregates into fixed bands. */
export function summarizeConversionLag(rows: LagAggregate[]) {
    const bands = lagBands.map(band => {
        const row = rows.find(item => item.band === band.id);
        return { ...band, events: Number(row?.events ?? 0), valueMinor: Number(row?.value ?? 0) };
    });
    const events = bands.reduce((sum, band) => sum + band.events, 0);
    const valueMinor = bands.reduce((sum, band) => sum + band.valueMinor, 0);
    const duration = rows.filter(row => row.band !== 'INVALID').reduce((sum, row) => sum + Number(row.duration ?? 0), 0);
    const quantile = (fraction: number) => {
        if (!events) return null;
        let cumulative = 0;
        for (const band of bands) {
            cumulative += band.events;
            if (cumulative >= Math.ceil(events * fraction)) return { minMs: band.minMs, maxMs: band.maxMs };
        }
        return null;
    };
    return { totals: { events, valueMinor, meanMs: events ? Math.round(duration / events) : null,
        invalidTimeEvents: Number(rows.find(row => row.band === 'INVALID')?.events ?? 0),
        medianBand: quantile(0.5), p95Band: quantile(0.95) }, bands };
}

export async function getConversionLag(ownerId: string, campaignId: string, days: number, now = new Date()) {
    const { start, end } = conversionPerformanceWindow(days, now);
    const campaigns = await targetedQuery<{ id: string; title: string }>(Prisma.sql`
        SELECT id, title FROM campaigns WHERE id = ${campaignId} AND advertiser_id = ${ownerId}`);
    if (!campaigns.length) throw new ConversionError(404, 'Campaign not found');
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const clickTime = Prisma.raw('c.created_at');
    const conversionTime = Prisma.raw('v.created_at');
    const cases = lagBands.filter(band => band.maxMs !== null).map(band =>
        Prisma.sql`WHEN lag_ms < ${band.maxMs} THEN ${band.id}`);
    const rows = await targetedQuery<LagAggregate>(Prisma.sql`
        WITH measured AS (
            SELECT ${epochMilliseconds(conversionTime, d1)} - ${epochMilliseconds(clickTime, d1)} AS lag_ms,
                v.value_minor AS value_minor
            FROM conversions v JOIN clicks c ON c.id = v.click_id AND c.campaign_id = v.campaign_id
            JOIN campaigns p ON p.id = v.campaign_id
            WHERE p.id = ${campaignId} AND p.advertiser_id = ${ownerId}
              AND ${timeRange(clickTime, start, end, d1)} AND ${timeRange(conversionTime, null, end, d1)}
        ), classified AS (
            SELECT lag_ms, value_minor, CASE WHEN lag_ms IS NULL OR lag_ms < 0 THEN 'INVALID'
                ${Prisma.join(cases, ' ')} ELSE ${'30D_PLUS'} END AS band FROM measured
        )
        SELECT band, COUNT(*) AS events, SUM(value_minor) AS value,
            SUM(CASE WHEN lag_ms >= 0 THEN CAST(lag_ms AS DOUBLE PRECISION) ELSE 0 END) AS duration
        FROM classified GROUP BY band`);
    return { campaign: campaigns[0], period: { days, start: start.toISOString(), end: end.toISOString(), timezone: 'UTC' as const },
        ...summarizeConversionLag(rows) };
}

export function conversionLagCsv(report: Awaited<ReturnType<typeof getConversionLag>>) {
    return ['band,min_ms,max_ms_exclusive,events,value_minor', ...report.bands.map(band =>
        [band.id, band.minMs, band.maxMs ?? '', band.events, band.valueMinor].join(','))].join('\n') + '\n';
}
