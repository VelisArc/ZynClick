import prisma from '../lib/prisma';

function amount(value: number | null | undefined): number {
    return Number.isFinite(value) ? Number(value) : 0;
}

/** Historical unit metrics include archived units and both CPM and CPC earnings. */
export async function getPublisherUnitReport(
    userId: string,
    days: number,
    limit: number,
    after?: string,
    now = new Date()
) {
    const end = now;
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - (days - 1));

    const units = await prisma.adUnit.findMany({
        where: {
            publisher: { user_id: userId },
            ...(after ? { id: { gt: after } } : {}),
        },
        select: {
            id: true, name: true, placement: true, platform: true, category: true,
            is_active: true, is_archived: true,
            publisher: { select: { domain: true } },
        },
        orderBy: { id: 'asc' },
        take: limit + 1,
    });
    const hasMore = units.length > limit;
    const page = units.slice(0, limit);
    const ids = page.map((unit) => unit.id);
    const timeRange = { gte: start, lt: end };
    const [impressions, clicks] = ids.length ? await Promise.all([
        prisma.impression.groupBy({
            by: ['ad_unit_id'],
            where: { ad_unit_id: { in: ids }, created_at: timeRange },
            _count: { _all: true },
            _sum: { billed_amount: true, publisher_earnings: true, platform_fee: true },
        }),
        prisma.click.groupBy({
            by: ['ad_unit_id'],
            where: { ad_unit_id: { in: ids }, created_at: timeRange },
            _count: { _all: true },
            _sum: { billed_amount: true, publisher_earnings: true, platform_fee: true },
        }),
    ]) : [[], []];
    const impressionsByUnit = new Map(impressions.map((row) => [row.ad_unit_id, row]));
    const clicksByUnit = new Map(clicks.map((row) => [row.ad_unit_id, row]));
    const rows = page.map((unit) => {
        const impression = impressionsByUnit.get(unit.id);
        const click = clicksByUnit.get(unit.id);
        const impressionCount = impression?._count._all || 0;
        const clickCount = click?._count._all || 0;
        const revenue = amount(impression?._sum.publisher_earnings) + amount(click?._sum.publisher_earnings);
        const gross = amount(impression?._sum.billed_amount) + amount(click?._sum.billed_amount);
        const fee = amount(impression?._sum.platform_fee) + amount(click?._sum.platform_fee);
        return {
            ...unit,
            impressions: impressionCount,
            clicks: clickCount,
            ctr: impressionCount ? Number((clickCount * 100 / impressionCount).toFixed(2)) : 0,
            ecpm: impressionCount ? Number((revenue * 1000 / impressionCount).toFixed(2)) : 0,
            revenue: Number(revenue.toFixed(2)),
            gross_revenue: Number(gross.toFixed(2)),
            platform_fee: Number(fee.toFixed(2)),
        };
    });
    return {
        period_days: days,
        start: start.toISOString(),
        end: end.toISOString(),
        rows,
        next_cursor: hasMore ? page[page.length - 1].id : null,
    };
}
