import { Prisma, Role } from '@prisma/client';
import prisma from '../lib/prisma';
import { calculateCTR, calculateECPM } from '../utils/helpers';

interface AnalyticsViewer {
    id: string;
    role: Role;
}

function getCampaignAccessWhere(
    campaignId: string,
    viewer?: AnalyticsViewer
): Prisma.CampaignWhereInput {
    if (!viewer || viewer.role === Role.ADMIN) {
        return { id: campaignId };
    }

    if (viewer.role === Role.ADVERTISER) {
        return { id: campaignId, advertiser_id: viewer.id };
    }

    return { id: '__unauthorized__' };
}

async function ensureCampaignAccess(campaignId: string, viewer?: AnalyticsViewer) {
    const campaign = await prisma.campaign.findFirst({
        where: getCampaignAccessWhere(campaignId, viewer),
        select: { id: true, spent: true, budget: true, bid_amount: true, title: true },
    });

    if (!campaign) {
        throw new Error('Campaign not found or access denied');
    }

    return campaign;
}

function getImpressionWhere(
    viewer?: AnalyticsViewer,
    campaignId?: string
): Prisma.ImpressionWhereInput {
    const where: Prisma.ImpressionWhereInput = {
        ...(campaignId ? { campaign_id: campaignId } : {}),
    };

    if (!viewer || viewer.role === Role.ADMIN) {
        return where;
    }

    if (viewer.role === Role.ADVERTISER) {
        where.campaign = { advertiser_id: viewer.id };
        return where;
    }

    where.campaign_id = '__unauthorized__';
    return where;
}

function extractCount(value: unknown): number {
    if (typeof value === 'number') {
        return value;
    }

    if (value && typeof value === 'object' && '_all' in value) {
        const nested = (value as { _all?: unknown })._all;
        if (typeof nested === 'number') {
            return nested;
        }
    }

    return 0;
}

export async function getCampaignAnalytics(
    campaignId: string,
    days: number = 30,
    viewer?: AnalyticsViewer
) {
    const campaign = await ensureCampaignAccess(campaignId, viewer);

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const [impressions, clicks] = await Promise.all([
        prisma.impression.count({
            where: {
                campaign_id: campaignId,
                created_at: { gte: startDate },
            },
        }),
        prisma.click.count({
            where: {
                campaign_id: campaignId,
                created_at: { gte: startDate },
            },
        }),
    ]);

    const ctr = calculateCTR(clicks, impressions);
    const ecpm = calculateECPM(campaign.spent, impressions);

    return {
        campaign_id: campaignId,
        title: campaign.title,
        period_days: days,
        impressions,
        clicks,
        ctr: `${ctr}%`,
        ecpm: `$${ecpm}`,
        spent: campaign.spent,
        budget: campaign.budget,
        remaining: Number.parseFloat((campaign.budget - campaign.spent).toFixed(2)),
    };
}

export async function getDailyBreakdown(
    campaignId: string,
    days: number = 7,
    viewer?: AnalyticsViewer
) {
    await ensureCampaignAccess(campaignId, viewer);

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const dailyImpressions = await prisma.impression.groupBy({
        by: ['created_at'],
        where: {
            campaign_id: campaignId,
            created_at: { gte: startDate },
        },
        _count: true,
    });

    const dailyClicks = await prisma.click.groupBy({
        by: ['created_at'],
        where: {
            campaign_id: campaignId,
            created_at: { gte: startDate },
        },
        _count: true,
    });

    const dailyMap = new Map<string, { impressions: number; clicks: number }>();

    for (let i = 0; i < days; i++) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        dailyMap.set(date.toISOString().split('T')[0], { impressions: 0, clicks: 0 });
    }

    for (const row of dailyImpressions) {
        const dateKey = new Date(row.created_at).toISOString().split('T')[0];
        const existing = dailyMap.get(dateKey);
        if (existing) {
            existing.impressions += extractCount(row._count);
        }
    }

    for (const row of dailyClicks) {
        const dateKey = new Date(row.created_at).toISOString().split('T')[0];
        const existing = dailyMap.get(dateKey);
        if (existing) {
            existing.clicks += extractCount(row._count);
        }
    }

    return Array.from(dailyMap.entries())
        .map(([date, stats]) => ({
            date,
            impressions: stats.impressions,
            clicks: stats.clicks,
            ctr: calculateCTR(stats.clicks, stats.impressions),
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
}

export async function getTopCampaigns(limit: number = 10) {
    const campaigns = await prisma.campaign.findMany({
        orderBy: { spent: 'desc' },
        take: limit,
        select: {
            id: true,
            title: true,
            status: true,
            budget: true,
            spent: true,
            bid_amount: true,
            _count: {
                select: { impressions: true, clicks: true },
            },
        },
    });

    return campaigns.map((campaign) => ({
        ...campaign,
        ctr: calculateCTR(campaign._count.clicks, campaign._count.impressions),
        ecpm: calculateECPM(campaign.spent, campaign._count.impressions),
    }));
}

export async function getGeoDistribution(campaignId?: string, viewer?: AnalyticsViewer) {
    if (campaignId) {
        await ensureCampaignAccess(campaignId, viewer);
    }

    const distribution = await prisma.impression.groupBy({
        by: ['country'],
        where: getImpressionWhere(viewer, campaignId),
        _count: true,
        orderBy: { _count: { country: 'desc' } },
        take: 20,
    });

    return distribution.map((row) => ({
        country: row.country || 'Unknown',
        impressions: extractCount(row._count),
    }));
}
