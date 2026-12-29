import { CampaignBillingModel, CampaignStatus, Prisma, Role } from '@prisma/client';
import prisma from '../lib/prisma';

export interface PortfolioViewer {
    id: string;
    role: Role;
}

export interface PortfolioOptions {
    days: number;
    limit: number;
    after?: string;
    asOf?: string;
    status?: CampaignStatus;
    billingModel?: CampaignBillingModel;
}

export function portfolioWindow(days: number, now = new Date()) {
    const end = new Date(now);
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
    return { start, end };
}

export function portfolioScope(viewer: PortfolioViewer): Prisma.CampaignWhereInput {
    if (viewer.role === Role.ADMIN) return {};
    if (viewer.role === Role.ADVERTISER) return { advertiser_id: viewer.id };
    throw new Error('Portfolio access denied');
}

type EventTotals = { campaignId: string; count: number; billed: number };

export function d1PortfolioTotalsQuery(table: 'impressions' | 'clicks', ids: string[], start: Date, end: Date) {
    return Prisma.sql`
        SELECT campaign_id, COUNT(*) AS total, SUM(billed_amount) AS billed
        FROM ${Prisma.raw(table)}
        WHERE campaign_id IN (${Prisma.join(ids)}) AND (
            (typeof(created_at) IN ('integer', 'real') AND created_at >= ${start.getTime()} AND created_at < ${end.getTime()})
            OR (typeof(created_at) = 'text' AND julianday(created_at) >= julianday(${start.toISOString()})
                AND julianday(created_at) < julianday(${end.toISOString()}))
        )
        GROUP BY campaign_id
    `;
}

async function readEventTotals(
    table: 'impressions' | 'clicks', ids: string[], start: Date, end: Date
): Promise<EventTotals[]> {
    if (!ids.length) return [];
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
        // D1 contains both Prisma millisecond timestamps and older ISO dates.
        const rows = await prisma.$queryRaw<Array<{
            campaign_id: string; total: number | bigint | string; billed: number | string | null;
        }>>(d1PortfolioTotalsQuery(table, ids, start, end));
        return rows.map(row => ({ campaignId: row.campaign_id, count: Number(row.total), billed: Number(row.billed || 0) }));
    }
    const where = { campaign_id: { in: ids }, created_at: { gte: start, lt: end } };
    const rows = table === 'impressions'
        ? await prisma.impression.groupBy({ by: ['campaign_id'], where, _count: { _all: true }, _sum: { billed_amount: true } })
        : await prisma.click.groupBy({ by: ['campaign_id'], where, _count: { _all: true }, _sum: { billed_amount: true } });
    return rows.map(row => ({ campaignId: row.campaign_id, count: row._count._all, billed: row._sum.billed_amount ?? 0 }));
}

export async function getPortfolioReport(viewer: PortfolioViewer, options: PortfolioOptions, now = new Date()) {
    const { days, limit, after } = options;
    if (!Number.isInteger(days) || days < 1 || days > 365 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError('Invalid portfolio report range');
    }
    const cutoff = options.asOf ? new Date(options.asOf) : now;
    if (!Number.isFinite(cutoff.getTime()) || cutoff.getTime() > now.getTime() || cutoff.getTime() < 946684800000) {
        throw new RangeError('Invalid portfolio cutoff');
    }
    const { start, end } = portfolioWindow(days, cutoff);
    const campaigns = await prisma.campaign.findMany({
        where: {
            ...portfolioScope(viewer),
            ...(after ? { id: { gt: after } } : {}),
            ...(options.status ? { status: options.status } : {}),
            ...(options.billingModel ? { billing_model: options.billingModel } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit + 1,
        select: { id: true, title: true, status: true, billing_model: true, budget: true, spent: true },
    });
    const hasMore = campaigns.length > limit;
    const page = campaigns.slice(0, limit);
    const ids = page.map((campaign) => campaign.id);
    const [impressions, clicks] = await Promise.all([
        readEventTotals('impressions', ids, start, end),
        readEventTotals('clicks', ids, start, end),
    ]);
    const impressionMap = new Map(impressions.map((row) => [row.campaignId, row]));
    const clickMap = new Map(clicks.map((row) => [row.campaignId, row]));
    const rows = page.map((campaign) => {
        const impression = impressionMap.get(campaign.id);
        const click = clickMap.get(campaign.id);
        const impressionCount = impression?.count ?? 0;
        const clickCount = click?.count ?? 0;
        const billed = (impression?.billed ?? 0) + (click?.billed ?? 0);
        return {
            ...campaign,
            impressions: impressionCount,
            clicks: clickCount,
            billed: Math.round(billed * 100) / 100,
            ctr_percent: impressionCount ? Math.round(clickCount / impressionCount * 10000) / 100 : 0,
            ecpm: impressionCount ? Math.round(billed / impressionCount * 100000) / 100 : 0,
        };
    });
    return {
        period: { start: start.toISOString(), end: end.toISOString(), days },
        permissions: { can_pause: viewer.role === Role.ADVERTISER },
        rows,
        next_cursor: hasMore ? page[page.length - 1].id : null,
    };
}

export function portfolioCsv(rows: Awaited<ReturnType<typeof getPortfolioReport>>['rows']): string {
    const escape = (value: string | number) => {
        let cell = String(value);
        // Prevent spreadsheet applications from interpreting user-controlled titles as formulas.
        if (typeof value === 'string' && /^[\s]*[=+@\-\t\r]/.test(cell)) cell = `'${cell}`;
        return `"${cell.replace(/"/g, '""')}"`;
    };
    const header = ['campaign_id', 'title', 'status', 'billing_model', 'budget', 'lifetime_spent', 'impressions', 'clicks', 'period_billed', 'ctr_percent', 'ecpm'];
    return [header, ...rows.map((row) => [row.id, row.title, row.status, row.billing_model, row.budget, row.spent, row.impressions, row.clicks, row.billed, row.ctr_percent, row.ecpm])]
        .map((row) => row.map(escape).join(',')).join('\r\n') + '\r\n';
}
