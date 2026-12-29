import prisma from '../lib/prisma';
import { readDailyCampaignCounts } from './daily-analytics.service';

interface PacingInput {
    budget: number;
    spent: number;
    status: string;
    start: Date | null;
    end: Date | null;
    recentSpend: number;
    recentDays: number;
}

const money = (value: number) => Math.round(value * 100) / 100;

/** Linear schedule pacing and a trailing spend projection, in INR. */
export function calculateCampaignPacing(input: PacingInput, now = new Date()) {
    const { budget, spent, status, start, end, recentSpend, recentDays } = input;
    const remaining = money(Math.max(0, budget - spent));
    const dailySpend = recentDays > 0 ? recentSpend / recentDays : 0;
    const scheduled = start && end && end.getTime() > start.getTime();
    const elapsed = scheduled
        ? Math.min(1, Math.max(0, (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())))
        : null;
    const expectedSpend = elapsed === null ? null : money(budget * elapsed);
    const utilization = budget > 0 ? spent / budget : 0;
    const deviation = elapsed === null ? null : utilization - elapsed;
    let pacing: 'INACTIVE' | 'UNSCHEDULED' | 'AHEAD' | 'BEHIND' | 'ON_TRACK';
    if (status !== 'ACTIVE') pacing = 'INACTIVE';
    else if (elapsed === null) pacing = 'UNSCHEDULED';
    else if (deviation !== null && deviation > 0.1) pacing = 'AHEAD';
    else if (deviation !== null && deviation < -0.1) pacing = 'BEHIND';
    else pacing = 'ON_TRACK';

    const exhaustion = status === 'ACTIVE' && dailySpend > 0 && remaining > 0
        ? new Date(now.getTime() + (remaining / dailySpend) * 86400000) : null;
    const exhaustionAt = exhaustion && Number.isFinite(exhaustion.getTime()) ? exhaustion.toISOString() : null;
    const recommendations: string[] = [];
    if (status !== 'ACTIVE') recommendations.push('Campaign is not active. Review its status before interpreting delivery.');
    else {
        if (remaining <= 0) recommendations.push('Budget is exhausted. Review funding before increasing the budget.');
        if (pacing === 'AHEAD') recommendations.push('Spend is ahead of the linear schedule. Review the bid and remaining budget.');
        if (pacing === 'BEHIND') recommendations.push('Spend is behind the linear schedule. Review targeting, bid and approval status.');
        if (recentDays > 0 && recentSpend === 0 && remaining > 0) recommendations.push('No spend in the completed observation days. Check inventory and targeting.');
        if (exhaustionAt && end && new Date(exhaustionAt) < end) recommendations.push('At the recent spend rate, budget may run out before the scheduled end.');
    }
    return {
        pacing, remainingBudget: remaining, budgetUsedPercent: money(utilization * 100),
        expectedSpend, spendDeviationPercent: deviation === null ? null : money(deviation * 100),
        averageDailySpend: money(dailySpend), estimatedExhaustionAt: exhaustionAt, recommendations,
    };
}

/** Only the owning advertiser can read campaign insights. */
export async function getCampaignInsights(id: string, advertiserId: string, days: number, now = new Date()) {
    const campaign = await prisma.campaign.findFirst({
        where: { id, advertiser_id: advertiserId },
        select: { id: true, title: true, status: true, budget: true, spent: true, start_date: true, end_date: true, created_at: true },
    });
    if (!campaign) return null;
    const daily = await readDailyCampaignCounts(id, days, now);
    // Use completed UTC days for projections so a partial day cannot distort the rate.
    const today = now.toISOString().slice(0, 10);
    const observationStart = new Date(Math.max(campaign.created_at.getTime(), campaign.start_date?.getTime() ?? 0));
    const firstFullDay = new Date(Date.UTC(observationStart.getUTCFullYear(), observationStart.getUTCMonth(),
        observationStart.getUTCDate() + (observationStart.getTime() % 86400000 === 0 ? 0 : 1)))
        .toISOString().slice(0, 10);
    const completed = daily.filter((row) => row.date < today && row.date >= firstFullDay);
    const spendRows = await readDailyCampaignSpend(id, completed.map((row) => row.date));
    const recentSpend = spendRows.reduce((sum, row) => sum + row, 0);
    const impressions = daily.reduce((sum, row) => sum + row.impressions, 0);
    const clicks = daily.reduce((sum, row) => sum + row.clicks, 0);
    return {
        campaignId: id, title: campaign.title, status: campaign.status, periodDays: days,
        observedAt: now.toISOString(), impressions, clicks,
        ctrPercent: impressions ? money(clicks / impressions * 100) : 0,
        budget: campaign.budget, spent: campaign.spent,
        ...calculateCampaignPacing({ budget: campaign.budget, spent: campaign.spent, status: campaign.status,
            start: campaign.start_date, end: campaign.end_date, recentSpend, recentDays: completed.length }, now),
        projectionBasis: { completedUtcDays: completed.length, billedSpend: money(recentSpend) }, daily,
    };
}

/** Sum billed events across both billing models over the bounded observation window. */
async function readDailyCampaignSpend(id: string, dates: string[]): Promise<number[]> {
    if (!dates.length) return [];
    const start = new Date(`${dates[0]}T00:00:00.000Z`);
    const end = new Date(new Date(`${dates[dates.length - 1]}T00:00:00.000Z`).getTime() + 86400000);
    const isD1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    // D1 supports legacy ISO dates as well as Prisma millisecond timestamps.
    const { Prisma } = await import('@prisma/client');
    const filter = isD1
        ? Prisma.sql`(CASE WHEN typeof(created_at) IN ('integer', 'real') THEN strftime('%Y-%m-%d', created_at / 1000.0, 'unixepoch') ELSE substr(created_at, 1, 10) END) >= ${dates[0]} AND (CASE WHEN typeof(created_at) IN ('integer', 'real') THEN strftime('%Y-%m-%d', created_at / 1000.0, 'unixepoch') ELSE substr(created_at, 1, 10) END) < ${end.toISOString().slice(0, 10)}`
        : Prisma.sql`created_at >= ${start} AND created_at < ${end}`;
    const [impressions, clicks] = await Promise.all((['impressions', 'clicks'] as const).map((table) =>
        prisma.$queryRaw<Array<{ total: number | string | null }>>(Prisma.sql`
            SELECT SUM(billed_amount) AS total FROM ${Prisma.raw(table)} WHERE campaign_id = ${id} AND ${filter}
        `)
    ));
    return [Number(impressions[0]?.total || 0), Number(clicks[0]?.total || 0)];
}
