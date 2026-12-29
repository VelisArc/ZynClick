import { Prisma, type PrismaClient } from '@prisma/client';
import prisma from '../lib/prisma';

type Counts = { impressions: number; clicks: number; earnings: number; gross: number };
type UnitState = {
    is_active: boolean;
    publisher_paused?: boolean;
    is_archived: boolean;
    delivery_mode: string;
    active_from: Date | null;
    active_until: Date | null;
    publisher: { status: string; is_archived: boolean };
};

const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const d1NumericTime = Prisma.raw("(typeof(created_at) IN ('integer', 'real') OR (typeof(created_at) = 'text' AND created_at NOT GLOB '*[^0-9eE.+-]*' AND CAST(created_at AS REAL) BETWEEN 100000000000 AND 999999999999999))");

function d1TimeRange(start: Date, end: Date) {
    return Prisma.sql`((${d1NumericTime} AND CAST(created_at AS REAL) >= ${start.getTime()} AND CAST(created_at AS REAL) < ${end.getTime()})
        OR (NOT ${d1NumericTime} AND julianday(created_at) >= julianday(${start.toISOString()})
            AND julianday(created_at) < julianday(${end.toISOString()})))`;
}

/** Equal-duration rolling windows ending at the supplied cutoff. */
export function inventoryReportWindow(days: number, end: Date) {
    if (!Number.isInteger(days) || days < 1 || days > 365 || !Number.isFinite(end.getTime())) {
        throw new RangeError('Invalid inventory report window');
    }
    const duration = days * 86400000;
    return { previousStart: new Date(end.getTime() - 2 * duration), start: new Date(end.getTime() - duration), end };
}

export function describeInventoryUnit(unit: UnitState, current: Counts, previous: Counts, now: Date) {
    let delivery: 'ARCHIVED' | 'SITE_UNAPPROVED' | 'PAUSED' | 'SCHEDULED' | 'ENDED' | 'READY';
    if (unit.is_archived || unit.publisher.is_archived) delivery = 'ARCHIVED';
    else if (unit.publisher.status !== 'APPROVED') delivery = 'SITE_UNAPPROVED';
    else if (!unit.is_active || unit.publisher_paused) delivery = 'PAUSED';
    else if (unit.delivery_mode === 'SCHEDULED' && unit.active_from && unit.active_from > now) delivery = 'SCHEDULED';
    else if (unit.delivery_mode === 'SCHEDULED' && unit.active_until && unit.active_until <= now) delivery = 'ENDED';
    else delivery = 'READY';

    const metrics = (counts: Counts) => ({
        impressions: counts.impressions, clicks: counts.clicks,
        earnings: round(counts.earnings), gross: round(counts.gross),
        ctrPercent: counts.impressions ? round(counts.clicks / counts.impressions * 100) : null,
        netEcpm: counts.impressions ? round(counts.earnings / counts.impressions * 1000) : null,
    });
    const change = (value: number, baseline: number) => baseline > 0 ? round((value - baseline) / baseline * 100, 1) : null;
    const recommendations: string[] = [];
    if (delivery === 'SITE_UNAPPROVED') recommendations.push('Complete website verification and approval before serving.');
    if (delivery === 'PAUSED') recommendations.push('Resume the ad unit if delivery is intended.');
    if (delivery === 'SCHEDULED') recommendations.push('Delivery is scheduled to start in the future.');
    if (delivery === 'ENDED') recommendations.push('Review the delivery schedule if this unit should be running.');
    if (delivery === 'ARCHIVED') recommendations.push('Restore the website and ad unit before serving.');
    if (delivery === 'READY' && current.impressions === 0) {
        recommendations.push('No recorded impressions in this window. Check the integration and eligible demand.');
    } else if (delivery === 'READY' && previous.impressions >= 100 && current.impressions < previous.impressions * 0.7) {
        recommendations.push('Recorded impressions fell by more than 30%. Review traffic and integration changes.');
    }
    return {
        delivery, current: metrics(current), previous: metrics(previous),
        change: { impressionsPercent: change(current.impressions, previous.impressions),
            earningsPercent: change(current.earnings, previous.earnings) }, recommendations,
    };
}

export interface InventoryReportOptions {
    days: number;
    limit: number;
    after?: string;
    websiteId?: string;
    state?: 'ALL' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
    asOf?: string;
}

/** Page inventory first, then aggregate only events belonging to those owned units. */
export async function getPublisherInventoryReport(userId: string, options: InventoryReportOptions, now = new Date(), db: PrismaClient = prisma) {
    const { days, limit, after, websiteId, state = 'ALL' } = options;
    const end = options.asOf ? new Date(options.asOf) : now;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isFinite(end.getTime()) || end.getTime() > now.getTime() || end.getTime() < 946684800000 ||
        !['ALL', 'ACTIVE', 'PAUSED', 'ARCHIVED'].includes(state)) throw new RangeError('Invalid inventory report options');
    const window = inventoryReportWindow(days, end);
    const units = await db.adUnit.findMany({
        where: {
            publisher: { user_id: userId, ...(websiteId ? { id: websiteId } : {}) },
            ...(after ? { id: { gt: after } } : {}),
            ...(state === 'ARCHIVED' ? { is_archived: true } : {}),
            ...(state === 'ACTIVE' ? { is_archived: false, is_active: true, publisher_paused: false } : {}),
            ...(state === 'PAUSED' ? { is_archived: false, OR: [{ is_active: false }, { publisher_paused: true }] } : {}),
        },
        orderBy: { id: 'asc' }, take: limit + 1,
        select: { id: true, name: true, size: true, platform: true, placement: true,
            is_active: true, publisher_paused: true, is_archived: true, delivery_mode: true, active_from: true, active_until: true,
            publisher: { select: { id: true, domain: true, status: true, is_archived: true } } },
    });
    const page = units.slice(0, limit);
    const ids = page.map(unit => unit.id);
    const readWindow = async (start: Date, end: Date): Promise<Map<string, Counts>> => {
        const totals = new Map<string, Counts>();
        if (!ids.length) return totals;
        if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
            type Row = { ad_unit_id: string; total: number | bigint; earnings: number | null; gross: number | null };
            const read = (table: 'impressions' | 'clicks') => db.$queryRaw<Row[]>(Prisma.sql`
                SELECT ad_unit_id, COUNT(*) AS total, SUM(publisher_earnings) AS earnings, SUM(billed_amount) AS gross
                FROM ${Prisma.raw(table)} WHERE ad_unit_id IN (${Prisma.join(ids)}) AND ${d1TimeRange(start, end)}
                GROUP BY ad_unit_id
            `);
            const [impressions, clicks] = await Promise.all([read('impressions'), read('clicks')]);
            for (const [rows, metric] of [[impressions, 'impressions'], [clicks, 'clicks']] as const) {
                for (const row of rows) {
                    const total = totals.get(row.ad_unit_id) ?? { impressions: 0, clicks: 0, earnings: 0, gross: 0 };
                    total[metric] = Number(row.total);
                    total.earnings += Number(row.earnings ?? 0);
                    total.gross += Number(row.gross ?? 0);
                    totals.set(row.ad_unit_id, total);
                }
            }
            return totals;
        }
        const where = { ad_unit_id: { in: ids }, created_at: { gte: start, lt: end } };
        const [impressions, clicks] = await Promise.all([
            db.impression.groupBy({ by: ['ad_unit_id'], where, _count: { _all: true }, _sum: { publisher_earnings: true, billed_amount: true } }),
            db.click.groupBy({ by: ['ad_unit_id'], where, _count: { _all: true }, _sum: { publisher_earnings: true, billed_amount: true } }),
        ]);
        const entry = (id: string) => {
            let row = totals.get(id);
            if (!row) { row = { impressions: 0, clicks: 0, earnings: 0, gross: 0 }; totals.set(id, row); }
            return row;
        };
        for (const row of impressions) {
            const total = entry(row.ad_unit_id);
            total.impressions = row._count._all;
            total.earnings += row._sum.publisher_earnings ?? 0;
            total.gross += row._sum.billed_amount ?? 0;
        }
        for (const row of clicks) {
            if (!row.ad_unit_id) continue;
            const total = entry(row.ad_unit_id);
            total.clicks = row._count._all;
            total.earnings += row._sum.publisher_earnings ?? 0;
            total.gross += row._sum.billed_amount ?? 0;
        }
        return totals;
    };
    const [current, previous] = await Promise.all([
        readWindow(window.start, window.end), readWindow(window.previousStart, window.start),
    ]);
    const empty = (): Counts => ({ impressions: 0, clicks: 0, earnings: 0, gross: 0 });
    return {
        period: { days, previousStart: window.previousStart.toISOString(), start: window.start.toISOString(), end: end.toISOString() },
        rows: page.map(unit => ({
            id: unit.id, name: unit.name, size: unit.size, platform: unit.platform, placement: unit.placement,
            website: { id: unit.publisher.id, domain: unit.publisher.domain },
            ...describeInventoryUnit(unit, current.get(unit.id) ?? empty(), previous.get(unit.id) ?? empty(), now),
        })),
        nextCursor: units.length > limit ? page[page.length - 1].id : null,
    };
}

export function inventoryReportCsv(report: Awaited<ReturnType<typeof getPublisherInventoryReport>>) {
    const cell = (value: string | number | null) => {
        let text = String(value ?? '');
        if (typeof value === 'string' && /^\s*[=+@\-\t\r]/.test(text)) text = "'" + text;
        return '"' + text.replaceAll('"', '""') + '"';
    };
    const header = ['unit_id', 'name', 'website', 'platform', 'size', 'delivery', 'period_start', 'period_end',
        'impressions', 'clicks', 'ctr_percent', 'earnings_inr', 'net_ecpm_inr', 'impressions_change_percent', 'earnings_change_percent'];
    return [header, ...report.rows.map(row => [row.id, row.name, row.website.domain, row.platform, row.size, row.delivery,
        report.period.start, report.period.end, row.current.impressions, row.current.clicks, row.current.ctrPercent,
        row.current.earnings, row.current.netEcpm, row.change.impressionsPercent, row.change.earningsPercent])]
        .map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Daily delivery for an owned unit, including zero-traffic UTC dates. */
export async function getPublisherUnitTrend(userId: string, unitId: string, days: number, asOf?: string, now = new Date(), db: PrismaClient = prisma) {
    const end = asOf ? new Date(asOf) : now;
    if (!Number.isFinite(end.getTime()) || end > now || end.getTime() < 946684800000) {
        throw new RangeError('Invalid inventory trend cutoff');
    }
    const window = inventoryReportWindow(days, end);
    const unit = await db.adUnit.findFirst({
        where: { id: unitId, publisher: { user_id: userId } },
        select: { id: true, name: true },
    });
    if (!unit) return null;
    const isD1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const day = isD1
        ? Prisma.sql`CASE WHEN ${d1NumericTime} THEN strftime('%Y-%m-%d', CAST(created_at AS REAL) / 1000.0, 'unixepoch') ELSE date(created_at) END`
        : Prisma.raw("to_char(created_at, 'YYYY-MM-DD')");
    const time = isD1
        ? d1TimeRange(window.start, end)
        : Prisma.sql`created_at >= ${window.start} AND created_at < ${end}`;
    type Row = { day: string; total: number | bigint; earnings: number | null };
    const read = (table: 'impressions' | 'clicks') => db.$queryRaw<Row[]>(Prisma.sql`
        SELECT ${day} AS day, COUNT(*) AS total, SUM(publisher_earnings) AS earnings
        FROM ${Prisma.raw(table)} WHERE ad_unit_id = ${unitId} AND ${time} GROUP BY ${day}
    `);
    const [impressions, clicks] = await Promise.all([read('impressions'), read('clicks')]);
    const dates = new Map<string, { date: string; impressions: number; clicks: number; earnings: number }>();
    const firstDay = new Date(window.start);
    firstDay.setUTCHours(0, 0, 0, 0);
    for (let date = firstDay.getTime(); date < end.getTime(); date += 86400000) {
        const key = new Date(date).toISOString().slice(0, 10);
        dates.set(key, { date: key, impressions: 0, clicks: 0, earnings: 0 });
    }
    for (const [rows, metric] of [[impressions, 'impressions'], [clicks, 'clicks']] as const) {
        for (const row of rows) {
            const target = dates.get(row.day);
            if (target) { target[metric] = Number(row.total); target.earnings += Number(row.earnings ?? 0); }
        }
    }
    return { unit, period: { start: window.start.toISOString(), end: end.toISOString(), days },
        daily: Array.from(dates.values(), row => ({ ...row, earnings: round(row.earnings) })) };
}
