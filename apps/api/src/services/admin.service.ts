import { CampaignStatus, Prisma, PublisherStatus, Role } from '@prisma/client';
import { deleteCache, deleteCachePattern, redis } from '../lib/redis';
import prisma from '../lib/prisma';
import { getPagination } from '../utils/helpers';
import { deleteCampaign, settleCampaign } from './campaign.service';
import { invalidateAdUnitResolutionCache } from './ad.service';

const PENDING_PUBLISHER_REVIEW_WHERE: Prisma.PublisherWhereInput = {
    status: PublisherStatus.PENDING,
    domain_verified: true,
    sitemap_policy_verified: true,
    integration_snippet_verified: true,
    final_verification_checked_at: { not: null },
    requested_daily_ads: { gt: 0 },
};

export async function getPendingPublishers(
    page: number = 1,
    limit: number = 20,
    search?: string
) {
    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);
    const trimmedSearch = String(search || '').trim();
    const where: Prisma.PublisherWhereInput = {
        ...PENDING_PUBLISHER_REVIEW_WHERE,
    };

    if (trimmedSearch) {
        where.OR = [
            { domain: { contains: trimmedSearch, mode: 'insensitive' } },
            { website_url: { contains: trimmedSearch, mode: 'insensitive' } },
            { user: { email: { contains: trimmedSearch, mode: 'insensitive' } } },
            { user: { name: { contains: trimmedSearch, mode: 'insensitive' } } },
        ];
    }

    const [publishers, total] = await Promise.all([
        prisma.publisher.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip,
            take,
            include: {
                user: {
                    select: { id: true, email: true, name: true },
                },
                _count: {
                    select: {
                        ad_units: true,
                    },
                },
            },
        }),
        prisma.publisher.count({ where }),
    ]);

    return { publishers, total, page: safePage, limit: safeLimit };
}

export async function getAllWebsites(params?: {
    page?: number;
    limit?: number;
    status?: PublisherStatus;
    search?: string;
}) {
    const page = params?.page ?? 1;
    const limit = params?.limit ?? 20;
    const status = params?.status;
    const search = params?.search?.trim();

    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);
    const where: Prisma.PublisherWhereInput = {};

    if (status) {
        where.status = status;
    }

    if (search) {
        where.OR = [
            { domain: { contains: search, mode: 'insensitive' } },
            { website_url: { contains: search, mode: 'insensitive' } },
            { user: { email: { contains: search, mode: 'insensitive' } } },
            { user: { name: { contains: search, mode: 'insensitive' } } },
        ];
    }

    const [websites, total] = await Promise.all([
        prisma.publisher.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip,
            take,
            include: {
                user: {
                    select: {
                        id: true,
                        email: true,
                        name: true,
                    },
                },
                ad_units: {
                    orderBy: { created_at: 'desc' },
                    take: 6,
                    select: {
                        id: true,
                        name: true,
                        size: true,
                        platform: true,
                        category: true,
                        placement: true,
                        display_preferences: true,
                        ads_per_page: true,
                        refresh_interval_seconds: true,
                        is_active: true,
                    },
                },
                _count: {
                    select: {
                        ad_units: true,
                    },
                },
            },
        }),
        prisma.publisher.count({ where }),
    ]);

    return { websites, total, page: safePage, limit: safeLimit };
}

export async function getAllUsers(params?: {
    page?: number;
    limit?: number;
    role?: Role;
    isActive?: boolean;
    search?: string;
}) {
    const page = params?.page ?? 1;
    const limit = params?.limit ?? 20;
    const role = params?.role;
    const isActive = params?.isActive;
    const search = params?.search?.trim();

    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);
    const where: Prisma.UserWhereInput = {};

    if (role) {
        where.role = role;
    }

    if (typeof isActive === 'boolean') {
        where.is_active = isActive;
    }

    if (search) {
        where.OR = [
            { email: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
        ];
    }

    const [users, total] = await Promise.all([
        prisma.user.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip,
            take,
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                is_active: true,
                created_at: true,
                wallet_balance: true,
                ad_credit_balance: true,
            },
        }),
        prisma.user.count({ where }),
    ]);

    return { users, total, page: safePage, limit: safeLimit };
}

export async function approvePublisher(publisherId: string) {
    return updatePublisherStatus(publisherId, PublisherStatus.APPROVED);
}

export async function rejectPublisher(publisherId: string) {
    return updatePublisherStatus(publisherId, PublisherStatus.REJECTED);
}

export async function banPublisher(publisherId: string) {
    return updatePublisherStatus(publisherId, PublisherStatus.BANNED);
}

export async function reactivatePublisherForReview(publisherId: string) {
    const publisher = await prisma.publisher.findUnique({
        where: { id: publisherId },
        select: {
            id: true,
            status: true,
        },
    });

    if (!publisher) {
        throw new Error('Publisher not found');
    }

    if (publisher.status === PublisherStatus.PENDING) {
        throw new Error('Website is already pending verification');
    }

    const now = new Date();
    return prisma.publisher.update({
        where: { id: publisherId },
        data: {
            status: PublisherStatus.PENDING,
            verified_at: null,
            final_verification_checked_at: null,
            requested_daily_ads: 0,
            auto_verification_checked_at: now,
            auto_verification_note:
                'Reactivated by admin. Publisher must set requested daily ads, run Final Verify, and submit for approval again.',
        },
    });
}

async function updatePublisherStatus(publisherId: string, status: PublisherStatus) {
    const publisher = await prisma.publisher.findUnique({
        where: { id: publisherId },
        select: {
            id: true,
            status: true,
            domain_verified: true,
            sitemap_policy_verified: true,
            integration_snippet_verified: true,
            final_verification_checked_at: true,
            requested_daily_ads: true,
        },
    });

    if (!publisher) {
        throw new Error('Publisher not found');
    }

    if (publisher.status === status) {
        throw new Error(`Publisher already ${status.toLowerCase()}`);
    }

    if (status === PublisherStatus.APPROVED) {
        const readyForApproval =
            publisher.domain_verified &&
            publisher.sitemap_policy_verified &&
            publisher.integration_snippet_verified &&
            Boolean(publisher.final_verification_checked_at) &&
            Number(publisher.requested_daily_ads || 0) > 0;

        if (!readyForApproval) {
            throw new Error(
                'Publisher final verification is incomplete. Ask publisher to run Final Verify again.'
            );
        }
    }

    const now = new Date();
    return prisma.publisher.update({
        where: { id: publisherId },
        data: {
            status,
            verified_at: status === PublisherStatus.APPROVED ? now : null,
            auto_verification_note:
                status === PublisherStatus.APPROVED
                    ? Number(publisher.requested_daily_ads || 0) > 1000000
                        ? 'Approved by admin. Unlimited ads/day request granted and live ad serving enabled.'
                        : 'Approved by admin. Live ad serving enabled at 1,000,000 ads/day or lower.'
                    : status === PublisherStatus.REJECTED
                      ? 'Rejected by admin review.'
                      : status === PublisherStatus.BANNED
                        ? 'Banned by admin review.'
                        : undefined,
        },
    });
}

export async function approveCampaign(campaignId: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });

    if (!campaign) {
        throw new Error('Campaign not found');
    }

    if (campaign.status !== CampaignStatus.PENDING) {
        throw new Error('Only pending campaigns can be approved');
    }

    if (Number(campaign.budget || 0) <= Number(campaign.spent || 0)) {
        throw new Error('Campaign has no remaining budget to activate');
    }

    const updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: { status: CampaignStatus.ACTIVE },
    });

    await deleteCache('active_campaigns');
    await deleteCachePattern('active_campaigns:*');

    return updated;
}

export async function rejectCampaign(campaignId: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });

    if (!campaign) {
        throw new Error('Campaign not found');
    }

    if (campaign.status === CampaignStatus.REJECTED) {
        throw new Error('Campaign already rejected');
    }

    if (campaign.status !== CampaignStatus.COMPLETED) {
        await settleCampaign(campaignId);
    }

    const updated = await prisma.campaign.update({
        where: { id: campaignId },
        data: { status: CampaignStatus.REJECTED },
    });

    await deleteCache('active_campaigns');
    await deleteCachePattern('active_campaigns:*');

    return updated;
}

export async function settleCampaignByAdmin(campaignId: string) {
    return settleCampaign(campaignId);
}

export async function suspendUser(userId: string) {
    return setUserActiveState(userId, false);
}

export async function activateUser(userId: string) {
    return setUserActiveState(userId, true);
}

export async function deleteUserByAdmin(userId: string, adminUserId?: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            role: true,
            wallet_balance: true,
            ad_credit_balance: true,
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    if (user.id === adminUserId) {
        throw new Error('You cannot delete your own admin account');
    }

    if (user.role === Role.ADMIN) {
        throw new Error('Admin account cannot be deleted from this action');
    }

    if (Number(user.wallet_balance || 0) > 0 || Number(user.ad_credit_balance || 0) > 0) {
        throw new Error(
            'User still has wallet or ad credit balance. Clear funds through normal settlement flow first.'
        );
    }

    await prisma.user.delete({ where: { id: user.id } });
    return { deleted: true, id: user.id };
}

export async function deleteWebsiteByAdmin(publisherId: string) {
    const publisher = await prisma.publisher.findUnique({
        where: { id: publisherId },
        select: {
            id: true,
            domain: true,
            website_url: true,
            _count: {
                select: {
                    ad_units: true,
                },
            },
        },
    });

    if (!publisher) {
        throw new Error('Website not found');
    }
    await prisma.publisher.delete({ where: { id: publisher.id } });

    invalidateAdUnitResolutionCache();
    return {
        deleted: true,
        id: publisher.id,
        domain: publisher.domain,
        website_url: publisher.website_url,
        deleted_ad_unit_count: publisher._count.ad_units,
    };
}

export async function deleteCampaignByAdmin(campaignId: string) {
    const campaign = await prisma.campaign.findUnique({
        where: { id: campaignId },
        select: {
            id: true,
            advertiser_id: true,
        },
    });

    if (!campaign) {
        throw new Error('Campaign not found');
    }

    await deleteCampaign(campaign.id, campaign.advertiser_id);
    return { deleted: true, id: campaign.id };
}

export async function deleteAdUnitByAdmin(adUnitId: string) {
    const adUnit = await prisma.adUnit.findUnique({
        where: { id: adUnitId },
        select: {
            id: true,
            name: true,
            publisher_id: true,
        },
    });

    if (!adUnit) {
        throw new Error('Delivery rule not found');
    }
    await prisma.adUnit.delete({ where: { id: adUnit.id } });

    invalidateAdUnitResolutionCache();
    return {
        deleted: true,
        id: adUnit.id,
        name: adUnit.name,
        website_id: adUnit.publisher_id,
    };
}

export async function banIP(ip: string, reason: string, bannedBy: string) {
    const banned = await prisma.bannedIP.upsert({
        where: { ip },
        create: { ip, reason, banned_by: bannedBy },
        update: { reason, banned_by: bannedBy },
    });

    await redis.set(`banned_ip:${ip}`, '1');

    return banned;
}

export async function unbanIP(ip: string) {
    await prisma.bannedIP.delete({ where: { ip } }).catch(() => {
        // Ignore if the IP is not present.
    });

    await redis.del(`banned_ip:${ip}`);

    return { unbanned: true };
}

export async function getGlobalStats() {
    const [
        totalUsers,
        totalPublishers,
        approvedPublishers,
        totalCampaigns,
        activeCampaigns,
        totalImpressions,
        totalClicks,
        totalBannedIPs,
    ] = await Promise.all([
        prisma.user.count(),
        prisma.publisher.count(),
        prisma.publisher.count({ where: { status: PublisherStatus.APPROVED } }),
        prisma.campaign.count(),
        prisma.campaign.count({ where: { status: CampaignStatus.ACTIVE } }),
        prisma.impression.count(),
        prisma.click.count(),
        prisma.bannedIP.count(),
    ]);

    const totalSpent = await prisma.campaign.aggregate({
        _sum: { spent: true },
    });

    const ctr = totalImpressions > 0 ? ((totalClicks / totalImpressions) * 100).toFixed(2) : '0.00';

    return {
        users: totalUsers,
        publishers: {
            total: totalPublishers,
            approved: approvedPublishers,
        },
        campaigns: {
            total: totalCampaigns,
            active: activeCampaigns,
        },
        impressions: totalImpressions,
        clicks: totalClicks,
        ctr: `${ctr}%`,
        total_revenue: totalSpent._sum.spent || 0,
        banned_ips: totalBannedIPs,
    };
}

export async function getAllCampaigns(
    status?: CampaignStatus,
    page: number = 1,
    limit: number = 20,
    search?: string
) {
    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);
    const trimmedSearch = String(search || '').trim();
    const where: Prisma.CampaignWhereInput = status ? { status } : {};
    if (trimmedSearch) {
        where.OR = [
            { title: { contains: trimmedSearch, mode: 'insensitive' } },
            { description: { contains: trimmedSearch, mode: 'insensitive' } },
            { advertiser: { email: { contains: trimmedSearch, mode: 'insensitive' } } },
            { advertiser: { name: { contains: trimmedSearch, mode: 'insensitive' } } },
        ];
    }

    const [campaigns, total] = await Promise.all([
        prisma.campaign.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip,
            take,
            include: {
                advertiser: {
                    select: { id: true, email: true, name: true },
                },
                _count: {
                    select: { impressions: true, clicks: true },
                },
            },
        }),
        prisma.campaign.count({ where }),
    ]);

    return { campaigns, total, page: safePage, limit: safeLimit };
}

export async function getAllAdUnits(params?: {
    page?: number;
    limit?: number;
    publisherId?: string;
    isActive?: boolean;
    search?: string;
}) {
    const page = params?.page ?? 1;
    const limit = params?.limit ?? 20;
    const publisherId = params?.publisherId;
    const isActive = params?.isActive;
    const search = String(params?.search || '').trim();

    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);
    const where: Prisma.AdUnitWhereInput = {
        is_archived: false,
        publisher: {
            is_archived: false,
        },
    };

    if (publisherId) {
        where.publisher_id = publisherId;
    }

    if (typeof isActive === 'boolean') {
        where.is_active = isActive;
    }

    if (search) {
        where.OR = [
            { name: { contains: search, mode: 'insensitive' } },
            { placement: { contains: search, mode: 'insensitive' } },
            { publisher: { domain: { contains: search, mode: 'insensitive' } } },
            { publisher: { website_url: { contains: search, mode: 'insensitive' } } },
            { publisher: { user: { email: { contains: search, mode: 'insensitive' } } } },
            { publisher: { user: { name: { contains: search, mode: 'insensitive' } } } },
        ];
    }

    const now = new Date();
    const [adUnits, total, activeCampaigns] = await Promise.all([
        prisma.adUnit.findMany({
            where,
            orderBy: { created_at: 'desc' },
            skip,
            take,
            include: {
                publisher: {
                    include: {
                        user: {
                            select: {
                                email: true,
                                name: true,
                            },
                        },
                    },
                },
                _count: {
                    select: {
                        impressions: true,
                    },
                },
            },
        }),
        prisma.adUnit.count({ where }),
        prisma.campaign.findMany({
            where: {
                status: CampaignStatus.ACTIVE,
                OR: [{ start_date: null }, { start_date: { lte: now } }],
                AND: [{ OR: [{ end_date: null }, { end_date: { gte: now } }] }],
            },
            select: {
                platform: true,
                category: true,
                ad_size: true,
                budget: true,
                spent: true,
            },
        }),
    ]);

    const adUnitsWithMatches = adUnits.map((adUnit) => {
        const matchedCampaigns = activeCampaigns.filter((campaign) => {
            const remainingBudget = Number(campaign.budget || 0) - Number(campaign.spent || 0);
            if (!(remainingBudget > 0)) {
                return false;
            }

            if (campaign.platform !== adUnit.platform) {
                return false;
            }

            if (campaign.ad_size && adUnit.size && campaign.ad_size !== adUnit.size) {
                return false;
            }

            if (
                adUnit.category !== 'GENERAL' &&
                campaign.category !== 'GENERAL' &&
                campaign.category !== adUnit.category
            ) {
                return false;
            }

            return true;
        }).length;

        return {
            ...adUnit,
            matched_campaigns: matchedCampaigns,
        };
    });

    return { ad_units: adUnitsWithMatches, total, page: safePage, limit: safeLimit };
}

function toSafeNumber(value: number | bigint | null | undefined) {
    if (typeof value === 'bigint') {
        return Number(value);
    }
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

export async function getAdminUserProfileDetails(userId: string) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            wallet_balance: true,
            ad_credit_balance: true,
            recovery_key_last4: true,
            recovery_key_created_at: true,
            api_key_2fa_enabled: true,
            api_key_2fa_updated_at: true,
            created_at: true,
            updated_at: true,
        },
    });

    if (!user) {
        throw new Error('User not found');
    }

    const [websites, campaigns] = await Promise.all([
        prisma.publisher.findMany({
            where: { user_id: userId },
            orderBy: { created_at: 'desc' },
            take: 50,
            select: {
                id: true,
                website_url: true,
                domain: true,
                sitemap_url: true,
                integration_code: true,
                requested_daily_ads: true,
                terms_accepted: true,
                terms_version: true,
                verification_method: true,
                verification_requested_at: true,
                domain_verified: true,
                domain_auto_verified: true,
                domain_last_verified_at: true,
                sitemap_policy_verified: true,
                sitemap_policy_note: true,
                integration_snippet_verified: true,
                integration_snippet_checked_at: true,
                final_verification_checked_at: true,
                verified_at: true,
                status: true,
                created_at: true,
                updated_at: true,
                ad_units: {
                    orderBy: { created_at: 'desc' },
                    take: 20,
                    select: {
                        id: true,
                        name: true,
                        size: true,
                        category: true,
                        platform: true,
                        placement: true,
                        ads_per_page: true,
                        refresh_interval_seconds: true,
                        is_active: true,
                        created_at: true,
                        _count: {
                            select: {
                                impressions: true,
                                clicks: true,
                            },
                        },
                    },
                },
                _count: {
                    select: {
                        ad_units: true,
                    },
                },
            },
        }),
        prisma.campaign.findMany({
            where: {
                advertiser_id: userId,
            },
            orderBy: { created_at: 'desc' },
            take: 60,
            select: {
                id: true,
                title: true,
                description: true,
                image_url: true,
                target_url: true,
                creative_payload: true,
                geo_target: true,
                status: true,
                platform: true,
                category: true,
                device_target: true,
                billing_model: true,
                budget: true,
                spent: true,
                bid_amount: true,
                expected_ctr: true,
                daily_impression_cap: true,
                ad_size: true,
                schedule_mode: true,
                start_date: true,
                end_date: true,
                created_at: true,
                updated_at: true,
                _count: {
                    select: {
                        impressions: true,
                        clicks: true,
                    },
                },
            },
        }),
    ]);

    const campaignTotals = campaigns.reduce(
        (acc, campaign) => {
            acc.totalBudget += toSafeNumber(campaign.budget);
            acc.totalSpent += toSafeNumber(campaign.spent);
            acc.totalBid += toSafeNumber(campaign.bid_amount);
            acc.totalImpressions += toSafeNumber(campaign._count?.impressions);
            acc.totalClicks += toSafeNumber(campaign._count?.clicks);
            return acc;
        },
        {
            totalBudget: 0,
            totalSpent: 0,
            totalBid: 0,
            totalImpressions: 0,
            totalClicks: 0,
        }
    );

    const websitesApproved = websites.filter(
        (item) => item.status === PublisherStatus.APPROVED && Boolean(item.verified_at)
    ).length;
    const campaignsActive = campaigns.filter((item) => item.status === CampaignStatus.ACTIVE).length;
    const campaignsPending = campaigns.filter((item) => item.status === CampaignStatus.PENDING).length;

    return {
        user,
        websites,
        campaigns,
        summary: {
            websites_total: websites.length,
            websites_approved: websitesApproved,
            campaigns_total: campaigns.length,
            campaigns_active: campaignsActive,
            campaigns_pending: campaignsPending,
            total_budget: Number(campaignTotals.totalBudget.toFixed(2)),
            total_spent: Number(campaignTotals.totalSpent.toFixed(2)),
            total_bid: Number(campaignTotals.totalBid.toFixed(2)),
            total_impressions: campaignTotals.totalImpressions,
            total_clicks: campaignTotals.totalClicks,
            weighted_ctr:
                campaignTotals.totalImpressions > 0
                    ? Number(
                          (
                              (campaignTotals.totalClicks / campaignTotals.totalImpressions) *
                              100
                          ).toFixed(2)
                      )
                    : 0,
            ad_units_total: websites.reduce(
                (acc, item) => acc + Number(item._count?.ad_units || 0),
                0
            ),
        },
    };
}

export async function activateAdUnit(adUnitId: string) {
    return setAdUnitActiveState(adUnitId, true);
}

export async function deactivateAdUnit(adUnitId: string) {
    return setAdUnitActiveState(adUnitId, false);
}

async function setAdUnitActiveState(adUnitId: string, isActive: boolean) {
    const adUnit = await prisma.adUnit.findUnique({ where: { id: adUnitId } });

    if (!adUnit) {
        throw new Error('Ad unit not found');
    }

    if (adUnit.is_active === isActive) {
        throw new Error(isActive ? 'Ad unit already active' : 'Ad unit already inactive');
    }

    return prisma.adUnit.update({
        where: { id: adUnitId },
        data: { is_active: isActive },
    });
}

async function setUserActiveState(userId: string, isActive: boolean) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, is_active: true, role: true },
    });

    if (!user) {
        throw new Error('User not found');
    }

    if (user.role === Role.ADMIN && !isActive) {
        throw new Error('Admin account cannot be suspended from this action');
    }

    if (user.is_active === isActive) {
        throw new Error(isActive ? 'User already active' : 'User already suspended');
    }

    return prisma.user.update({
        where: { id: userId },
        data: {
            is_active: isActive,
            token_version: { increment: 1 },
        },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            is_active: true,
            token_version: true,
        },
    });
}
