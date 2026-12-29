import { describeCampaignPacing } from '../utils/campaign-pacing';
import {
    AdCategory,
    CampaignBillingModel,
    CampaignStatus,
    CampaignScheduleMode,
    DeviceTarget,
    InventoryPlatform,
    PaymentStatus,
    PaymentType,
    Prisma,
} from '@prisma/client';
import { isCategoryAllowedForPlatform } from '../constants/ads';
import {
    CREATIVE_MODE_IMAGE_ONLY,
    CREATIVE_MODE_IMAGE_WITH_LINK,
    CreativeMode,
    detectCreativeMode,
    normalizeTargetUrlForStorage,
    toPublicTargetUrl,
} from '../constants/campaign';
import {
    CREATIVE_AD_PRICE_MULTIPLIER,
    MIN_CLICK_COST_INR,
    MIN_IMPRESSION_COST_INR,
} from '../constants/monetization';
import { deleteCache, deleteCachePattern, setCache } from '../lib/redis';
import prisma from '../lib/prisma';
import { inventoryDomainPolicySchema, type InventoryDomainPolicy } from '../lib/inventory-domain-policy';
import { campaignFrequencyPolicySchema, type CampaignFrequencyPolicy } from '../lib/campaign-frequency-policy';
import { dailySpendLimitSchemaValue } from './campaign-daily-spend.service';
import { calculateCTR, calculateECPM, getPagination } from '../utils/helpers';

const CAMPAIGNS_CACHE_KEY = 'active_campaigns';
const MAX_CAMPAIGN_DURATION_DAYS = 180;
const AUTO_SETTLE_ELIGIBLE_STATUSES = [
    CampaignStatus.PENDING,
    CampaignStatus.ACTIVE,
    CampaignStatus.PAUSED,
];
const AUTO_SETTLE_BATCH_LIMIT = Math.max(
    Number.parseInt(process.env.AUTO_SETTLE_BATCH_LIMIT || '25', 10) || 25,
    1
);
const BLOCKED_POLICY_KEYWORDS = [
    'adult',
    'porn',
    'casino',
    'gambling',
    'malware',
    'phishing',
    'crack',
    'hack',
    'fake traffic',
    'copyright violation',
];
const BLOCKED_HOST_FRAGMENTS = [
    '.local',
    '.internal',
    '.test',
    'localhost',
    '127.0.0.1',
    '0.0.0.0',
];
const FUNDING_PRECISION = 100;
const IS_PRODUCTION = String(process.env.NODE_ENV || 'development').toLowerCase() === 'production';
const INTERNAL_UPLOAD_ROUTE_PREFIX = '/uploads/';

type CampaignFundingSplit = {
    fromAdCredit: number;
    fromWallet: number;
};

type CampaignCreativeMediaType = 'IMAGE' | 'GIF' | 'VIDEO';

type CampaignPolicyReview = {
    approved: boolean;
    auto_reject: boolean;
    score: number;
    reasons: string[];
    warnings: string[];
    summary: string;
};

function asObjectRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function isTextOnlyCreativePayload(value: unknown): boolean {
    return String(asObjectRecord(value).asset_mode || '')
        .trim()
        .toUpperCase() === 'TEXT_ONLY';
}

function creativePayloadHasTextContent(value: unknown): boolean {
    const payload = asObjectRecord(value);
    return ['headline', 'secondary_title', 'description', 'cta_label', 'brand_name'].some(
        (key) => String(payload[key] || '').trim().length > 0
    );
}

function normalizeGeoTargets(geoTargets: string[] = []): string[] {
    return Array.from(
        new Set(
            geoTargets.map((item) => item.trim().toUpperCase()).filter((item) => item.length === 2)
        )
    );
}

function sanitizeJsonObject(value: Record<string, unknown> | undefined) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }

    const cleaned = Object.fromEntries(
        Object.entries(value).filter(([, entry]) => entry !== undefined)
    );
    return Object.keys(cleaned).length > 0
        ? (cleaned as Prisma.InputJsonObject)
        : undefined;
}

function assertDateRange(startDate?: Date, endDate?: Date) {
    if (startDate && endDate && endDate <= startDate) {
        throw new Error('end_date must be greater than start_date');
    }
}

function daysBetween(startDate: Date, endDate: Date): number {
    const millis = endDate.getTime() - startDate.getTime();
    return millis / (1000 * 60 * 60 * 24);
}

function isIpv4Address(host: string): boolean {
    return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
}

function isPrivateHost(host: string): boolean {
    const normalized = host.toLowerCase();
    if (BLOCKED_HOST_FRAGMENTS.some((fragment) => normalized.includes(fragment))) {
        return true;
    }

    if (!isIpv4Address(normalized)) {
        return false;
    }

    const parts = normalized.split('.').map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
        return true;
    }

    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) {
        return true;
    }

    if (a === 192 && b === 168) {
        return true;
    }

    if (a === 172 && b >= 16 && b <= 31) {
        return true;
    }

    if (a === 169 && b === 254) {
        return true;
    }

    return false;
}

function hasBlockedAssetExtension(pathname: string): boolean {
    const lower = pathname.toLowerCase();
    return ['.html', '.htm', '.php', '.js', '.txt', '.json'].some((ext) =>
        lower.endsWith(ext)
    );
}

function isTrustedCreativeUploadUrl(url: URL): boolean {
    const pathname = String(url.pathname || '');
    if (!pathname.startsWith(INTERNAL_UPLOAD_ROUTE_PREFIX)) {
        return false;
    }

    const host = String(url.hostname || '').toLowerCase();
    if (!host) {
        return false;
    }

    if (!isPrivateHost(host)) {
        return true;
    }

    if (!IS_PRODUCTION) {
        return ['localhost', '127.0.0.1'].includes(host);
    }

    const configuredHosts = [
        process.env.PUBLIC_API_URL,
        process.env.APP_BASE_URL,
        process.env.PUBLIC_BASE_URL,
        process.env.PUBLIC_SITE_URL,
    ]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .flatMap((value) => {
            try {
                return [new URL(value).hostname.toLowerCase()];
            } catch {
                return [];
            }
        });

    return configuredHosts.includes(host);
}

function roundMoney(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.round(value * FUNDING_PRECISION) / FUNDING_PRECISION;
}

function toSafeNumber(value: bigint | number | null | undefined): number {
    if (typeof value === 'bigint') {
        return Number(value);
    }

    const numeric = Number(value || 0);
    return Number.isFinite(numeric) ? numeric : 0;
}

function toUTCDateKey(value: Date): string {
    const date = new Date(value);
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function ensurePositiveAmount(value: number): number {
    const normalized = roundMoney(value);
    if (normalized <= 0) {
        throw new Error('Campaign budget must be greater than zero');
    }
    return normalized;
}

function ensureNonNegativeAmount(value: number): number {
    const normalized = roundMoney(value);
    if (normalized < 0) {
        throw new Error('Campaign budget cannot be negative');
    }
    return normalized;
}

function normalizeCreativeMediaType(value: unknown): CampaignCreativeMediaType {
    const normalized = String(value || '')
        .trim()
        .toUpperCase();
    if (normalized === 'VIDEO') {
        return 'VIDEO';
    }
    if (normalized === 'GIF') {
        return 'GIF';
    }
    return 'IMAGE';
}

function campaignCreativeMediaTypeMultiplier(mediaType: CampaignCreativeMediaType): number {
    if (mediaType === 'VIDEO') {
        return 1.35;
    }
    if (mediaType === 'GIF') {
        return 1.12;
    }
    return 1;
}

export function minimumBudgetForBillingModel(
    model: CampaignBillingModel,
    creativePayload?: Record<string, unknown>
): number {
    const base = model === CampaignBillingModel.CPC ? MIN_CLICK_COST_INR : MIN_IMPRESSION_COST_INR;
    const mediaType = normalizeCreativeMediaType(creativePayload?.media_type);
    return roundMoney(base * CREATIVE_AD_PRICE_MULTIPLIER * campaignCreativeMediaTypeMultiplier(mediaType));
}

function splitCampaignFunding(
    amount: number,
    balances: { ad_credit_balance: number; wallet_balance: number }
): CampaignFundingSplit {
    const required = ensurePositiveAmount(amount);
    const availableAdCredit = Math.max(0, roundMoney(balances.ad_credit_balance || 0));
    const availableWallet = Math.max(0, roundMoney(balances.wallet_balance || 0));

    const fromAdCredit = Math.min(required, availableAdCredit);
    const remaining = roundMoney(required - fromAdCredit);
    const fromWallet = Math.min(remaining, availableWallet);
    const funded = roundMoney(fromAdCredit + fromWallet);

    if (funded + 0.009 < required) {
        throw new Error(
            `Insufficient ad balance. Required ${required.toFixed(2)} INR, available ${(availableAdCredit + availableWallet).toFixed(2)} INR.`
        );
    }

    return {
        fromAdCredit: roundMoney(fromAdCredit),
        fromWallet: roundMoney(fromWallet),
    };
}

function remainingFundingBySource(input: {
    budget: number;
    spent: number;
    fundedAdCredit: number;
    fundedWallet: number;
}) {
    const budget = Math.max(0, roundMoney(input.budget || 0));
    const spent = Math.max(0, roundMoney(input.spent || 0));
    const fundedAdCredit = Math.max(0, roundMoney(input.fundedAdCredit || 0));
    const fundedWallet = Math.max(0, roundMoney(input.fundedWallet || 0));

    const consumedFromAdCredit = Math.min(fundedAdCredit, spent);
    const consumedFromWallet = Math.max(0, spent - consumedFromAdCredit);
    const remainingAdCredit = Math.max(0, roundMoney(fundedAdCredit - consumedFromAdCredit));
    const remainingWallet = Math.max(0, roundMoney(fundedWallet - consumedFromWallet));
    const remainingBudget = Math.max(0, roundMoney(budget - spent));

    return {
        remainingAdCredit: Math.min(remainingAdCredit, remainingBudget),
        remainingWallet: Math.min(
            remainingWallet,
            Math.max(0, roundMoney(remainingBudget - remainingAdCredit))
        ),
    };
}

function evaluateCampaignPolicy(input: {
    title: string;
    description?: string;
    target_url?: string;
    image_url?: string;
    has_text_creative?: boolean;
    budget: number;
    bid_amount: number;
    daily_impression_cap?: number;
    start_date?: Date;
    end_date?: Date;
}): CampaignPolicyReview {
    const hardFailures: string[] = [];
    const warnings: string[] = [];
    let score = 100;
    const joinedText = [input.title, input.description || '', input.target_url || '']
        .join(' ')
        .toLowerCase();

    for (const keyword of BLOCKED_POLICY_KEYWORDS) {
        if (joinedText.includes(keyword)) {
            hardFailures.push(`Blocked keyword detected: ${keyword}`);
            score -= 45;
        }
    }

    if (input.image_url) {
        try {
            const image = new URL(input.image_url);
            const trustedUploadUrl = isTrustedCreativeUploadUrl(image);
            if (!trustedUploadUrl && !['https:'].includes(image.protocol)) {
                hardFailures.push('Creative image URL must use HTTPS');
                score -= 30;
            }
            if (!trustedUploadUrl && isPrivateHost(image.hostname)) {
                hardFailures.push('Creative image host must be a public domain');
                score -= 30;
            }
            if (hasBlockedAssetExtension(image.pathname)) {
                warnings.push('Creative image URL appears to reference non-image content');
                score -= 12;
            }
            if (image.href.length > 2048) {
                warnings.push('Creative image URL is too long');
                score -= 8;
            }
        } catch {
            hardFailures.push('Invalid image URL');
            score -= 30;
        }
    } else if (!input.has_text_creative) {
        hardFailures.push('Campaign creative must include media or text copy');
        score -= 30;
    }

    if (input.target_url) {
        try {
            const target = new URL(input.target_url);
            if (!['https:'].includes(target.protocol)) {
                hardFailures.push('Target URL must use HTTPS');
                score -= 35;
            }
            if (isPrivateHost(target.hostname)) {
                hardFailures.push('Target URL host must be a public domain');
                score -= 35;
            }
            if (target.href.length > 2048) {
                warnings.push('Target URL is too long');
                score -= 8;
            }
        } catch {
            hardFailures.push('Invalid target URL');
            score -= 35;
        }
    }

    if (input.bid_amount > input.budget) {
        hardFailures.push('Bid amount is higher than campaign budget');
        score -= 40;
    }

    if (input.daily_impression_cap && input.daily_impression_cap < 100) {
        warnings.push('daily_impression_cap is too low for stable delivery');
        score -= 10;
    }

    if (input.start_date && input.end_date) {
        const duration = daysBetween(input.start_date, input.end_date);
        if (duration > MAX_CAMPAIGN_DURATION_DAYS) {
            warnings.push(
                `Campaign duration exceeds ${MAX_CAMPAIGN_DURATION_DAYS} days (shorter duration recommended)`
            );
            score -= 12;
        }
    }

    const normalizedScore = Math.max(0, Math.min(100, Math.round(score)));
    const autoReject = hardFailures.length > 0 || normalizedScore < 45;
    const approved = !autoReject && warnings.length === 0 && normalizedScore >= 65;
    const summary = autoReject
        ? `Auto rejected: ${hardFailures[0] || 'Policy violation detected'}`
        : approved
          ? 'Passed automated checks. Sent for admin approval.'
          : `Submitted for admin review: ${warnings[0] || 'Additional policy checks required'}`;

    return {
        approved,
        auto_reject: autoReject,
        score: normalizedScore,
        reasons: [...hardFailures, ...warnings],
        warnings,
        summary,
    };
}

function toPublicCampaign<T extends { target_url: string }>(
    campaign: T
): Omit<T, 'target_url'> & { target_url: string | null; creative_mode: CreativeMode } {
    const creativeMode = detectCreativeMode(campaign.target_url);
    return {
        ...campaign,
        creative_mode: creativeMode,
        target_url: toPublicTargetUrl(campaign.target_url),
    };
}

export function buildCampaignPolicyReview(input: {
    title: string;
    description?: string | null;
    target_url?: string | null;
    image_url?: string | null;
    creative_payload?: Record<string, unknown> | null;
    budget: number;
    bid_amount: number;
    daily_impression_cap?: number | null;
    start_date?: Date | null;
    end_date?: Date | null;
}) {
    return evaluateCampaignPolicy({
        title: input.title,
        description: input.description || undefined,
        target_url: input.target_url || undefined,
        image_url: input.image_url || undefined,
        has_text_creative: creativePayloadHasTextContent(input.creative_payload),
        budget: input.budget,
        bid_amount: input.bid_amount,
        daily_impression_cap: input.daily_impression_cap || undefined,
        start_date: input.start_date || undefined,
        end_date: input.end_date || undefined,
    });
}

export async function settleExpiredCampaigns(params?: {
    advertiserId?: string;
    campaignId?: string;
    now?: Date;
    limit?: number;
}) {
    const now = params?.now || new Date();
    const limit = Math.max(1, Math.min(params?.limit || AUTO_SETTLE_BATCH_LIMIT, 100));
    const candidates = await prisma.campaign.findMany({
        where: {
            status: {
                in: AUTO_SETTLE_ELIGIBLE_STATUSES,
            },
            end_date: {
                not: null,
                lte: now,
            },
            ...(params?.advertiserId ? { advertiser_id: params.advertiserId } : {}),
            ...(params?.campaignId ? { id: params.campaignId } : {}),
        },
        orderBy: [{ end_date: 'asc' }, { updated_at: 'asc' }],
        take: limit,
        select: {
            id: true,
        },
    });

    let settled = 0;
    let errors = 0;
    const campaignIds: string[] = [];

    for (const candidate of candidates) {
        try {
            await settleCampaign(candidate.id, params?.advertiserId);
            settled += 1;
            campaignIds.push(candidate.id);
        } catch (error) {
            const message = error instanceof Error ? error.message : '';
            if (message.toLowerCase().includes('already settled')) {
                continue;
            }
            errors += 1;
        }
    }

    return {
        checked: candidates.length,
        settled,
        errors,
        campaign_ids: campaignIds,
        as_of: now.toISOString(),
    };
}

export async function createCampaign(
    advertiserId: string,
    data: {
        title: string;
        description?: string;
        target_url?: string;
        image_url?: string;
        creative_mode?: CreativeMode;
        creative_payload?: Record<string, unknown>;
        geo_target: string[];
        platform: InventoryPlatform;
        category: AdCategory;
        device_target: DeviceTarget;
        budget: number;
        bid_amount: number;
        billing_model?: CampaignBillingModel;
        ad_size?: string;
        start_date?: Date;
        end_date?: Date;
        expected_ctr?: number;
        daily_impression_cap?: number;
        inventory_domain_policy?: InventoryDomainPolicy;
        frequency_policy?: CampaignFrequencyPolicy;
        daily_spend_limit?: number;
        schedule_mode?: CampaignScheduleMode;
        total_amount?: number;
        accept_ad_policy?: boolean;
    }
) {
    const scheduleMode = data.schedule_mode || 'ONE_TIME';
    if (data.daily_spend_limit !== undefined && (!Number.isFinite(data.daily_spend_limit) ||
        data.daily_spend_limit <= 0 || data.daily_spend_limit > dailySpendLimitSchemaValue ||
        Number(data.daily_spend_limit.toFixed(2)) !== data.daily_spend_limit)) throw new Error('Invalid daily spend limit');
    const creativePayload = sanitizeJsonObject(data.creative_payload);
    assertDateRange(data.start_date, data.end_date);
    if (scheduleMode === 'ONE_TIME' && !data.end_date) {
        throw new Error('end_date is required for ONE_TIME campaign');
    }

    if (!isCategoryAllowedForPlatform(data.category, data.platform)) {
        throw new Error(`Category ${data.category} is not allowed for ${data.platform}`);
    }

    if (!data.accept_ad_policy) {
        throw new Error('Ad policy acceptance is required');
    }

    const requiresImageUrl = !isTextOnlyCreativePayload(creativePayload);
    if (requiresImageUrl && !data.image_url) {
        throw new Error('Image URL is required');
    }
    if (!requiresImageUrl && !creativePayloadHasTextContent(creativePayload)) {
        throw new Error('Text-only creative requires headline, description, CTA, or brand text');
    }

    if (data.daily_impression_cap && data.daily_impression_cap < 100) {
        throw new Error('daily_impression_cap must be at least 100');
    }

    const creativeMode = data.creative_mode || CREATIVE_MODE_IMAGE_WITH_LINK;
    const targetUrl = normalizeTargetUrlForStorage(creativeMode, data.target_url);
    const reviewTargetUrl =
        creativeMode === CREATIVE_MODE_IMAGE_WITH_LINK ? toPublicTargetUrl(targetUrl) : undefined;
    const policyReview = evaluateCampaignPolicy({
        title: data.title,
        description: data.description,
        target_url: reviewTargetUrl || undefined,
        image_url: data.image_url || undefined,
        has_text_creative: creativePayloadHasTextContent(creativePayload),
        budget: data.budget,
        bid_amount: data.bid_amount,
        daily_impression_cap: data.daily_impression_cap,
        start_date: data.start_date,
        end_date: data.end_date,
    });
    const budget = ensurePositiveAmount(data.budget);
    const billingModel = data.billing_model || CampaignBillingModel.CPM;
    if (
        creativeMode === CREATIVE_MODE_IMAGE_ONLY &&
        billingModel === CampaignBillingModel.CPC
    ) {
        throw new Error('CPC pricing is not allowed for IMAGE_ONLY creative mode');
    }
    const minimumBudget = minimumBudgetForBillingModel(billingModel, creativePayload);
    if (budget + 1e-9 < minimumBudget) {
        throw new Error(
            `Budget is too low for ${billingModel} pricing. Minimum budget required is INR ${minimumBudget.toFixed(2)}.`
        );
    }
    const campaignStatus = policyReview.auto_reject ? CampaignStatus.REJECTED : CampaignStatus.PENDING;

    const campaign = await prisma.$transaction(async (tx) => {
        const account = await tx.user.findUnique({
            where: { id: advertiserId },
            select: {
                wallet_balance: true,
                ad_credit_balance: true,
            },
        });
        if (!account) {
            throw new Error('Advertiser account not found');
        }

        const funding = splitCampaignFunding(budget, account);
        const createdCampaign = await tx.campaign.create({
            data: {
                advertiser_id: advertiserId,
                title: data.title,
                description: data.description,
                target_url: targetUrl,
                image_url: data.image_url || '',
                creative_payload: creativePayload,
                geo_target: normalizeGeoTargets(data.geo_target),
                platform: data.platform,
                category: data.category,
                device_target: data.device_target,
                budget,
                bid_amount: data.bid_amount,
                billing_model: billingModel,
                expected_ctr: data.expected_ctr,
                daily_impression_cap: data.daily_impression_cap,
                inventory_domain_policy: data.inventory_domain_policy
                    ? JSON.stringify(inventoryDomainPolicySchema.parse(data.inventory_domain_policy)) : null,
                frequency_policy: data.frequency_policy
                    ? JSON.stringify(campaignFrequencyPolicySchema.parse(data.frequency_policy)) : null,
                daily_spend_limit: data.daily_spend_limit,
                funded_wallet_amount: funding.fromWallet,
                funded_ad_credit_amount: funding.fromAdCredit,
                schedule_mode: scheduleMode,
                ad_size: data.ad_size || '300x250',
                start_date: data.start_date,
                end_date: data.end_date,
                status: campaignStatus,
            },
        });

        await tx.user.update({
            where: { id: advertiserId },
            data: {
                wallet_balance:
                    funding.fromWallet > 0 ? { decrement: funding.fromWallet } : undefined,
                ad_credit_balance:
                    funding.fromAdCredit > 0 ? { decrement: funding.fromAdCredit } : undefined,
            },
        });

        if (funding.fromAdCredit > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: advertiserId,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: -funding.fromAdCredit,
                    currency: 'INR',
                    provider: 'campaign_funding_ad_credit',
                    notes: {
                        campaign_id: createdCampaign.id,
                        action: 'reserve_campaign_budget',
                    },
                },
            });
        }

        if (funding.fromWallet > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: advertiserId,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: -funding.fromWallet,
                    currency: 'INR',
                    provider: 'campaign_funding_wallet',
                    notes: {
                        campaign_id: createdCampaign.id,
                        action: 'reserve_campaign_budget',
                    },
                },
            });
        }

        return createdCampaign;
    });

    await deleteCache(CAMPAIGNS_CACHE_KEY);
    await deleteCachePattern('active_campaigns:*');

    return {
        ...toPublicCampaign(campaign),
        policy_review: {
            approved: policyReview.approved,
            auto_reject: policyReview.auto_reject,
            score: policyReview.score,
            reasons: policyReview.reasons,
            warnings: policyReview.warnings,
            summary: policyReview.summary,
            required_policy_links: [
                '/ad-content-policy.html',
                '/publisher-policy.html',
                '/advertiser-policy.html',
                '/anti-fraud-policy.html',
                '/acceptable-use-policy.html',
                '/privacy-policy.html',
                '/cookie-policy.html',
                '/terms-of-service.html',
                '/refund-policy.html',
                '/compliance-policy.html',
            ],
        },
    };
}

export async function getAdvertiserCampaigns(
    advertiserId: string,
    page: number = 1,
    limit: number = 20
) {
    await settleExpiredCampaigns({ advertiserId });
    const { skip, take, page: safePage, limit: safeLimit } = getPagination(page, limit);

    const [campaigns, total] = await Promise.all([
        prisma.campaign.findMany({
            where: { advertiser_id: advertiserId },
            orderBy: { created_at: 'desc' },
            skip,
            take,
            include: {
                _count: {
                    select: {
                        impressions: true,
                        clicks: true,
                    },
                },
            },
        }),
        prisma.campaign.count({ where: { advertiser_id: advertiserId } }),
    ]);

    return {
        campaigns: campaigns.map((campaign) => {
            const publicCampaign = toPublicCampaign(campaign);
            return {
                ...publicCampaign,
                policy_review: buildCampaignPolicyReview({
                    title: campaign.title,
                    description: campaign.description,
                    target_url: publicCampaign.target_url || undefined,
                    image_url: campaign.image_url,
                    creative_payload: asObjectRecord(campaign.creative_payload),
                    budget: campaign.budget,
                    bid_amount: campaign.bid_amount,
                    daily_impression_cap: campaign.daily_impression_cap,
                    start_date: campaign.start_date,
                    end_date: campaign.end_date,
                }),
            };
        }),
        total,
        page: safePage,
        limit: safeLimit,
    };
}

export async function getCampaignById(campaignId: string, advertiserId?: string) {
    await settleExpiredCampaigns({
        advertiserId,
        campaignId,
        limit: 1,
    });

    const where: Prisma.CampaignWhereInput = {
        id: campaignId,
        ...(advertiserId ? { advertiser_id: advertiserId } : {}),
    };

    const campaign = await prisma.campaign.findFirst({
        where,
        include: {
            _count: {
                select: {
                    impressions: true,
                    clicks: true,
                },
            },
        },
    });

    if (!campaign) {
        throw new Error('Campaign not found');
    }

    const publicCampaign = toPublicCampaign(campaign);
    return {
        ...publicCampaign,
        policy_review: buildCampaignPolicyReview({
            title: campaign.title,
            description: campaign.description,
            target_url: publicCampaign.target_url || undefined,
            image_url: campaign.image_url,
            creative_payload: asObjectRecord(campaign.creative_payload),
            budget: campaign.budget,
            bid_amount: campaign.bid_amount,
            daily_impression_cap: campaign.daily_impression_cap,
            start_date: campaign.start_date,
            end_date: campaign.end_date,
        }),
        ctr:
            campaign._count.impressions > 0
                ? Number.parseFloat(
                      ((campaign._count.clicks / campaign._count.impressions) * 100).toFixed(2)
                  )
                : 0,
        remaining_budget: Number.parseFloat((campaign.budget - campaign.spent).toFixed(2)),
    };
}

export async function getAdvertiserReport(advertiserId: string, days: number = 30) {
    await settleExpiredCampaigns({ advertiserId });
    const safeDays = Math.min(Math.max(Math.floor(days), 1), 365);
    const startDate = new Date();
    startDate.setUTCHours(0, 0, 0, 0);
    startDate.setUTCDate(startDate.getUTCDate() - (safeDays - 1));

    const campaigns = await prisma.campaign.findMany({
        where: { advertiser_id: advertiserId },
        select: {
            id: true,
            status: true,
            budget: true,
            spent: true,
        },
    });

    if (!campaigns.length) {
        return {
            period_days: safeDays,
            summary: {
                impressions: 0,
                clicks: 0,
                ctr: 0,
                ecpm: 0,
                revenue: 0,
                total_budget: 0,
                total_spent: 0,
                total_remaining: 0,
                active_campaigns: 0,
                paused_campaigns: 0,
                pending_campaigns: 0,
                rejected_campaigns: 0,
                completed_campaigns: 0,
            },
            daily: [],
        };
    }

    const [dailyImpressionRows, dailyClickRows, dailyClickSpendRows] = await Promise.all([
        prisma.$queryRaw<
            Array<{ day: Date; impressions: bigint | number; billed_spend: number | null }>
        >`
            SELECT
                DATE(i.created_at) AS day,
                COUNT(*) AS impressions,
                COALESCE(SUM(i.billed_amount), 0) AS billed_spend
            FROM impressions i
            INNER JOIN campaigns c ON c.id = i.campaign_id
            WHERE c.advertiser_id = ${advertiserId}
              AND i.created_at >= ${startDate}
            GROUP BY day
        `,
        prisma.$queryRaw<Array<{ day: Date; clicks: bigint | number }>>`
            SELECT
                DATE(cl.created_at) AS day,
                COUNT(*) AS clicks
            FROM clicks cl
            INNER JOIN campaigns c ON c.id = cl.campaign_id
            WHERE c.advertiser_id = ${advertiserId}
              AND cl.created_at >= ${startDate}
            GROUP BY day
        `,
        prisma.$queryRaw<Array<{ day: Date; billed_spend: number | null }>>`
            SELECT
                DATE(cl.created_at) AS day,
                COALESCE(SUM(cl.billed_amount), 0) AS billed_spend
            FROM clicks cl
            INNER JOIN campaigns c ON c.id = cl.campaign_id
            WHERE c.advertiser_id = ${advertiserId}
              AND cl.created_at >= ${startDate}
            GROUP BY day
        `,
    ]);

    const dailyMap = new Map<string, { impressions: number; clicks: number; spend: number }>();
    for (let i = 0; i < safeDays; i += 1) {
        const day = new Date(startDate);
        day.setUTCDate(startDate.getUTCDate() + i);
        dailyMap.set(toUTCDateKey(day), { impressions: 0, clicks: 0, spend: 0 });
    }

    for (const row of dailyImpressionRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (!entry) {
            continue;
        }
        entry.impressions += toSafeNumber(row.impressions);
        entry.spend += toSafeNumber(row.billed_spend);
    }

    for (const row of dailyClickSpendRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (!entry) {
            continue;
        }
        entry.spend += toSafeNumber(row.billed_spend);
    }

    for (const row of dailyClickRows) {
        const key = toUTCDateKey(new Date(row.day));
        const entry = dailyMap.get(key);
        if (!entry) {
            continue;
        }
        entry.clicks += toSafeNumber(row.clicks);
    }

    const daily = Array.from(dailyMap.entries())
        .map(([date, stats]) => {
            const spend = roundMoney(stats.spend);
            return {
                date,
                impressions: stats.impressions,
                clicks: stats.clicks,
                ctr: calculateCTR(stats.clicks, stats.impressions),
                ecpm: calculateECPM(spend, stats.impressions),
                revenue: spend,
            };
        })
        .sort((a, b) => a.date.localeCompare(b.date));

    const impressions = daily.reduce((sum, row) => sum + row.impressions, 0);
    const clicks = daily.reduce((sum, row) => sum + row.clicks, 0);
    const periodSpend = roundMoney(daily.reduce((sum, row) => sum + row.revenue, 0));
    const totalBudget = roundMoney(campaigns.reduce((sum, row) => sum + row.budget, 0));
    const totalSpent = roundMoney(campaigns.reduce((sum, row) => sum + row.spent, 0));
    const totalRemaining = roundMoney(
        campaigns.reduce((sum, row) => sum + Math.max(0, row.budget - row.spent), 0)
    );
    const byStatus = campaigns.reduce(
        (acc, row) => {
            const status = String(row.status || '').toUpperCase();
            if (status === 'ACTIVE') acc.active += 1;
            else if (status === 'PAUSED') acc.paused += 1;
            else if (status === 'PENDING') acc.pending += 1;
            else if (status === 'REJECTED') acc.rejected += 1;
            else if (status === 'COMPLETED') acc.completed += 1;
            return acc;
        },
        { active: 0, paused: 0, pending: 0, rejected: 0, completed: 0 }
    );

    return {
        period_days: safeDays,
        summary: {
            impressions,
            clicks,
            ctr: calculateCTR(clicks, impressions),
            ecpm: calculateECPM(periodSpend, impressions),
            revenue: periodSpend,
            total_budget: totalBudget,
            total_spent: totalSpent,
            total_remaining: totalRemaining,
            active_campaigns: byStatus.active,
            paused_campaigns: byStatus.paused,
            pending_campaigns: byStatus.pending,
            rejected_campaigns: byStatus.rejected,
            completed_campaigns: byStatus.completed,
        },
        daily,
    };
}

export function requiresCampaignReview(current: CampaignStatus, requested: CampaignStatus | undefined, materialChange: boolean) {
    if (requested === CampaignStatus.DRAFT || (!materialChange && requested !== CampaignStatus.PENDING)) return false;
    return current === CampaignStatus.ACTIVE || current === CampaignStatus.PAUSED ||
        current === CampaignStatus.REJECTED || current === CampaignStatus.PENDING || current === CampaignStatus.DRAFT;
}

export function assertCampaignStatusTransition(
    current: CampaignStatus,
    next: CampaignStatus | undefined,
    endDate: Date | null,
    now = new Date()
) {
    if (next === CampaignStatus.ACTIVE &&
        (current === CampaignStatus.REJECTED || current === CampaignStatus.PENDING)) {
        throw new Error(current === CampaignStatus.REJECTED
            ? 'Rejected campaign cannot be resumed. Create a new compliant campaign.'
            : 'Campaign is pending admin review and cannot be resumed yet.');
    }
    if (next === CampaignStatus.ACTIVE && current !== CampaignStatus.PAUSED && current !== CampaignStatus.ACTIVE) {
        throw new Error('Only paused campaigns can be resumed.');
    }
    if (next === CampaignStatus.PAUSED && current !== CampaignStatus.ACTIVE && current !== CampaignStatus.PAUSED) {
        throw new Error('Only active campaigns can be paused.');
    }
    if (next === CampaignStatus.PENDING && current !== CampaignStatus.DRAFT && current !== CampaignStatus.REJECTED) {
        throw new Error('Only draft or rejected campaigns can be submitted for review.');
    }
    if (next === CampaignStatus.ACTIVE && endDate && endDate.getTime() <= now.getTime()) {
        throw new Error('Expired campaigns cannot be resumed.');
    }
}

export async function updateCampaign(
    campaignId: string,
    advertiserId: string,
    data: Partial<{
        title: string;
        description: string;
        target_url: string;
        image_url: string;
        creative_mode: CreativeMode;
        creative_payload: Record<string, unknown>;
        geo_target: string[];
        platform: InventoryPlatform;
        category: AdCategory;
        device_target: DeviceTarget;
        budget: number;
        bid_amount: number;
        billing_model: CampaignBillingModel;
        expected_ctr: number;
        daily_impression_cap: number;
        schedule_mode: CampaignScheduleMode;
        ad_size: string;
        status: CampaignStatus;
        start_date: Date;
        end_date: Date;
    }>,
    expectedStatus?: CampaignStatus
) {
    await settleExpiredCampaigns({
        advertiserId,
        campaignId,
        limit: 1,
    });

    const { creative_mode, creative_payload, ...rawData } = data;
    const normalizedCreativePayload = sanitizeJsonObject(creative_payload);

    const campaign = await prisma.$transaction(async (tx) => {
        const existing = await tx.campaign.findFirst({
            where: { id: campaignId, advertiser_id: advertiserId },
        });

        if (!existing) {
            throw new Error('Campaign not found or access denied');
        }

        if (expectedStatus && existing.status !== expectedStatus) {
            throw new Error('Campaign status changed. Refresh and retry.');
        }

        if (existing.status === CampaignStatus.COMPLETED) {
            throw new Error('Settled campaign is read-only. Create a new campaign.');
        }

        assertCampaignStatusTransition(existing.status, rawData.status, existing.end_date);

        const payload: Prisma.CampaignUpdateInput = { ...rawData };
        if (creative_payload !== undefined) {
            payload.creative_payload = normalizedCreativePayload ?? Prisma.JsonNull;
        }

        if (rawData.geo_target) {
            payload.geo_target = normalizeGeoTargets(rawData.geo_target);
        }

        const nextStartDate = rawData.start_date ?? existing.start_date ?? undefined;
        const nextEndDate = rawData.end_date ?? existing.end_date ?? undefined;
        const nextScheduleMode = rawData.schedule_mode ?? existing.schedule_mode;
        const nextCategory = rawData.category ?? existing.category;
        const nextPlatform = rawData.platform ?? existing.platform;
        assertDateRange(nextStartDate, nextEndDate);
        if (nextScheduleMode === 'ONE_TIME' && !nextEndDate) {
            throw new Error('end_date is required for ONE_TIME campaign');
        }
        if (rawData.daily_impression_cap && rawData.daily_impression_cap < 100) {
            throw new Error('daily_impression_cap must be at least 100');
        }
        const requestedStatus = rawData.status ?? existing.status;
        const allowZeroBudget =
            requestedStatus === CampaignStatus.PAUSED ||
            requestedStatus === CampaignStatus.COMPLETED;
        const nextBudget = allowZeroBudget
            ? ensureNonNegativeAmount(rawData.budget ?? existing.budget)
            : ensurePositiveAmount(rawData.budget ?? existing.budget);
        if (rawData.status === CampaignStatus.ACTIVE && nextBudget <= existing.spent) {
            throw new Error('Campaign has no remaining budget.');
        }
        const nextBillingModel = rawData.billing_model ?? existing.billing_model;
        if (nextBudget > 0) {
            const minimumBudget = minimumBudgetForBillingModel(
                nextBillingModel,
                normalizedCreativePayload || undefined
            );
            if (nextBudget + 1e-9 < minimumBudget) {
                throw new Error(
                    `Budget is too low for ${nextBillingModel} pricing. Minimum budget required is INR ${minimumBudget.toFixed(2)}.`
                );
            }
        }
        if (nextBudget < roundMoney(existing.spent)) {
            throw new Error('Budget cannot be lower than amount already spent');
        }
        let nextBid = rawData.bid_amount ?? existing.bid_amount;
        if (allowZeroBudget && nextBudget === 0) {
            nextBid = 0;
            payload.bid_amount = 0;
        }
        if (nextBudget > 0 && nextBid > nextBudget) {
            throw new Error('bid_amount cannot exceed campaign budget');
        }
        if (!isCategoryAllowedForPlatform(nextCategory, nextPlatform)) {
            throw new Error(`Category ${nextCategory} is not allowed for ${nextPlatform}`);
        }

        const nextCreativeMode = creative_mode ?? detectCreativeMode(existing.target_url);
        if (
            nextCreativeMode === CREATIVE_MODE_IMAGE_ONLY &&
            nextBillingModel === CampaignBillingModel.CPC
        ) {
            throw new Error('CPC pricing is not allowed for IMAGE_ONLY creative mode');
        }
        const nextEffectiveCreativePayload = normalizedCreativePayload || existing.creative_payload;
        const nextRequiresImageUrl = !isTextOnlyCreativePayload(nextEffectiveCreativePayload);
        const nextImageUrl = rawData.image_url ?? existing.image_url;
        if (nextRequiresImageUrl && !nextImageUrl) {
            throw new Error('Image URL is required');
        }
        if (!nextRequiresImageUrl && !creativePayloadHasTextContent(nextEffectiveCreativePayload)) {
            throw new Error('Text-only creative requires headline, description, CTA, or brand text');
        }

        const currentPublicTarget = toPublicTargetUrl(existing.target_url);
        const nextTargetCandidate = rawData.target_url ?? currentPublicTarget;

        payload.image_url = nextImageUrl || '';
        payload.target_url = normalizeTargetUrlForStorage(nextCreativeMode, nextTargetCandidate);

        // Material changes must pass the same review gate as a new campaign.
        const reviewFields = new Set([
            'title', 'description', 'target_url', 'image_url', 'geo_target', 'platform', 'category',
            'device_target', 'budget', 'bid_amount', 'billing_model', 'expected_ctr',
            'daily_impression_cap', 'schedule_mode', 'ad_size', 'start_date', 'end_date',
        ]);
        const changes = {
            ...rawData,
            ...(rawData.target_url !== undefined ? { target_url: payload.target_url } : {}),
            ...(rawData.geo_target ? { geo_target: normalizeGeoTargets(rawData.geo_target) } : {}),
        };
        const materialChange = Object.entries(changes).some(([key, value]) =>
            reviewFields.has(key) && value !== undefined &&
            JSON.stringify(value) !== JSON.stringify(existing[key as keyof typeof existing])
        ) || (creative_mode !== undefined && nextCreativeMode !== detectCreativeMode(existing.target_url)) ||
            (creative_payload !== undefined && JSON.stringify(normalizedCreativePayload) !== JSON.stringify(existing.creative_payload));
        if (requiresCampaignReview(existing.status, rawData.status, materialChange)) {
            const review = evaluateCampaignPolicy({
                title: rawData.title ?? existing.title,
                description: rawData.description ?? existing.description ?? undefined,
                target_url: nextCreativeMode === CREATIVE_MODE_IMAGE_WITH_LINK ? nextTargetCandidate || undefined : undefined,
                image_url: nextImageUrl || undefined,
                has_text_creative: creativePayloadHasTextContent(nextEffectiveCreativePayload),
                budget: nextBudget,
                bid_amount: nextBid,
                daily_impression_cap: rawData.daily_impression_cap ?? existing.daily_impression_cap ?? undefined,
                start_date: nextStartDate,
                end_date: nextEndDate,
            });
            payload.status = review.auto_reject ? CampaignStatus.REJECTED : CampaignStatus.PENDING;
        }

        const existingFundedAdCredit = Math.max(
            0,
            roundMoney((existing as { funded_ad_credit_amount?: number }).funded_ad_credit_amount || 0)
        );
        const existingFundedWallet = Math.max(
            0,
            roundMoney((existing as { funded_wallet_amount?: number }).funded_wallet_amount || 0)
        );
        let fundedAdCredit = existingFundedAdCredit;
        let fundedWallet = existingFundedWallet;
        const budgetDelta = roundMoney(nextBudget - existing.budget);

        if (budgetDelta > 0) {
            const account = await tx.user.findUnique({
                where: { id: advertiserId },
                select: {
                    wallet_balance: true,
                    ad_credit_balance: true,
                },
            });
            if (!account) {
                throw new Error('Advertiser account not found');
            }
            const extraFunding = splitCampaignFunding(budgetDelta, account);
            fundedAdCredit = roundMoney(fundedAdCredit + extraFunding.fromAdCredit);
            fundedWallet = roundMoney(fundedWallet + extraFunding.fromWallet);

            await tx.user.update({
                where: { id: advertiserId },
                data: {
                    wallet_balance:
                        extraFunding.fromWallet > 0 ? { decrement: extraFunding.fromWallet } : undefined,
                    ad_credit_balance:
                        extraFunding.fromAdCredit > 0 ? { decrement: extraFunding.fromAdCredit } : undefined,
                },
            });

            if (extraFunding.fromAdCredit > 0) {
                await tx.paymentTransaction.create({
                    data: {
                        user_id: advertiserId,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: -extraFunding.fromAdCredit,
                        currency: 'INR',
                        provider: 'campaign_funding_ad_credit',
                        notes: {
                            campaign_id: campaignId,
                            action: 'increase_campaign_budget',
                        },
                    },
                });
            }

            if (extraFunding.fromWallet > 0) {
                await tx.paymentTransaction.create({
                    data: {
                        user_id: advertiserId,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: -extraFunding.fromWallet,
                        currency: 'INR',
                        provider: 'campaign_funding_wallet',
                        notes: {
                            campaign_id: campaignId,
                            action: 'increase_campaign_budget',
                        },
                    },
                });
            }
        } else if (budgetDelta < 0) {
            const refundableAmount = roundMoney(Math.abs(budgetDelta));
            const remaining = remainingFundingBySource({
                budget: existing.budget,
                spent: existing.spent,
                fundedAdCredit: existingFundedAdCredit,
                fundedWallet: existingFundedWallet,
            });

            const refundAdCredit = Math.min(refundableAmount, remaining.remainingAdCredit);
            const refundWallet = Math.min(
                roundMoney(refundableAmount - refundAdCredit),
                remaining.remainingWallet
            );

            fundedAdCredit = roundMoney(existingFundedAdCredit - refundAdCredit);
            fundedWallet = roundMoney(existingFundedWallet - refundWallet);

            if (refundAdCredit > 0 || refundWallet > 0) {
                await tx.user.update({
                    where: { id: advertiserId },
                    data: {
                        ad_credit_balance:
                            refundAdCredit > 0 ? { increment: refundAdCredit } : undefined,
                        wallet_balance: refundWallet > 0 ? { increment: refundWallet } : undefined,
                    },
                });
            }

            if (refundAdCredit > 0) {
                await tx.paymentTransaction.create({
                    data: {
                        user_id: advertiserId,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: refundAdCredit,
                        currency: 'INR',
                        provider: 'campaign_refund_ad_credit',
                        notes: {
                            campaign_id: campaignId,
                            action: 'reduce_campaign_budget',
                        },
                    },
                });
            }

            if (refundWallet > 0) {
                await tx.paymentTransaction.create({
                    data: {
                        user_id: advertiserId,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: refundWallet,
                        currency: 'INR',
                        provider: 'campaign_refund_wallet',
                        notes: {
                            campaign_id: campaignId,
                            action: 'reduce_campaign_budget',
                        },
                    },
                });
            }
        }

        payload.budget = nextBudget;
        payload.funded_ad_credit_amount = fundedAdCredit;
        payload.funded_wallet_amount = fundedWallet;

        return tx.campaign.update({
            where: { id: campaignId, ...(rawData.status || expectedStatus || materialChange ? { status: existing.status } : {}) },
            data: payload,
        });
    });

    await deleteCache(CAMPAIGNS_CACHE_KEY);
    await deleteCachePattern('active_campaigns:*');

    const publicCampaign = toPublicCampaign(campaign);
    return {
        ...publicCampaign,
        policy_review: buildCampaignPolicyReview({
            title: campaign.title,
            description: campaign.description,
            target_url: publicCampaign.target_url || undefined,
            image_url: campaign.image_url,
            creative_payload: asObjectRecord(campaign.creative_payload),
            budget: campaign.budget,
            bid_amount: campaign.bid_amount,
            daily_impression_cap: campaign.daily_impression_cap,
            start_date: campaign.start_date,
            end_date: campaign.end_date,
        }),
    };
}

export async function settleCampaign(campaignId: string, advertiserId?: string) {
    const campaign = await prisma.$transaction(async (tx) => {
        const existing = await tx.campaign.findFirst({
            where: {
                id: campaignId,
                ...(advertiserId ? { advertiser_id: advertiserId } : {}),
            },
        });

        if (!existing) {
            throw new Error('Campaign not found or access denied');
        }

        if (existing.status === CampaignStatus.COMPLETED) {
            throw new Error('Campaign is already settled');
        }

        const spent = Math.max(0, roundMoney(existing.spent || 0));
        const budget = Math.max(0, roundMoney(existing.budget || 0));
        const settledBudget = Math.min(spent, budget);
        const fundedAdCredit = Math.max(
            0,
            roundMoney((existing as { funded_ad_credit_amount?: number }).funded_ad_credit_amount || 0)
        );
        const fundedWallet = Math.max(
            0,
            roundMoney((existing as { funded_wallet_amount?: number }).funded_wallet_amount || 0)
        );

        const remaining = remainingFundingBySource({
            budget,
            spent: settledBudget,
            fundedAdCredit,
            fundedWallet,
        });

        const refundAdCredit = roundMoney(remaining.remainingAdCredit);
        const refundWallet = roundMoney(remaining.remainingWallet);
        const consumedAdCredit = roundMoney(Math.max(0, fundedAdCredit - refundAdCredit));
        const consumedWallet = roundMoney(Math.max(0, fundedWallet - refundWallet));

        if (refundAdCredit > 0 || refundWallet > 0) {
            await tx.user.update({
                where: { id: existing.advertiser_id },
                data: {
                    ad_credit_balance:
                        refundAdCredit > 0 ? { increment: refundAdCredit } : undefined,
                    wallet_balance: refundWallet > 0 ? { increment: refundWallet } : undefined,
                },
            });
        }

        if (refundAdCredit > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: existing.advertiser_id,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: refundAdCredit,
                    currency: 'INR',
                    provider: 'campaign_settlement_refund_ad_credit',
                    notes: {
                        campaign_id: existing.id,
                        action: 'campaign_stop_settle',
                    },
                },
            });
        }

        if (refundWallet > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: existing.advertiser_id,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: refundWallet,
                    currency: 'INR',
                    provider: 'campaign_settlement_refund_wallet',
                    notes: {
                        campaign_id: existing.id,
                        action: 'campaign_stop_settle',
                    },
                },
            });
        }

        return tx.campaign.update({
            where: { id: existing.id },
            data: {
                status: CampaignStatus.COMPLETED,
                budget: settledBudget,
                bid_amount: 0,
                funded_ad_credit_amount: consumedAdCredit,
                funded_wallet_amount: consumedWallet,
            },
        });
    });

    await deleteCache(CAMPAIGNS_CACHE_KEY);
    await deleteCachePattern('active_campaigns:*');

    const publicCampaign = toPublicCampaign(campaign);
    return {
        ...publicCampaign,
        settlement: {
            settled: true,
            remaining_budget: roundMoney(Math.max(0, campaign.budget - campaign.spent)),
        },
    };
}

export async function deleteCampaign(campaignId: string, advertiserId: string) {
    await prisma.$transaction(async (tx) => {
        const existing = await tx.campaign.findFirst({
            where: { id: campaignId, advertiser_id: advertiserId },
        });

        if (!existing) {
            throw new Error('Campaign not found or access denied');
        }

        const remaining = remainingFundingBySource({
            budget: existing.budget,
            spent: existing.spent,
            fundedAdCredit: (existing as { funded_ad_credit_amount?: number }).funded_ad_credit_amount || 0,
            fundedWallet: (existing as { funded_wallet_amount?: number }).funded_wallet_amount || 0,
        });
        const refundAdCredit = roundMoney(remaining.remainingAdCredit);
        const refundWallet = roundMoney(remaining.remainingWallet);

        await tx.campaign.delete({ where: { id: campaignId } });

        if (refundAdCredit > 0 || refundWallet > 0) {
            await tx.user.update({
                where: { id: advertiserId },
                data: {
                    ad_credit_balance: refundAdCredit > 0 ? { increment: refundAdCredit } : undefined,
                    wallet_balance: refundWallet > 0 ? { increment: refundWallet } : undefined,
                },
            });
        }

        if (refundAdCredit > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: advertiserId,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: refundAdCredit,
                    currency: 'INR',
                    provider: 'campaign_refund_ad_credit',
                    notes: {
                        campaign_id: campaignId,
                        action: 'delete_campaign_refund',
                    },
                },
            });
        }

        if (refundWallet > 0) {
            await tx.paymentTransaction.create({
                data: {
                    user_id: advertiserId,
                    type: PaymentType.ADJUSTMENT,
                    status: PaymentStatus.SUCCESS,
                    amount: refundWallet,
                    currency: 'INR',
                    provider: 'campaign_refund_wallet',
                    notes: {
                        campaign_id: campaignId,
                        action: 'delete_campaign_refund',
                    },
                },
            });
        }
    });

    await deleteCache(CAMPAIGNS_CACHE_KEY);
    await deleteCachePattern('active_campaigns:*');

    return { deleted: true };
}

export async function refreshActiveCampaignsCache() {
    const now = new Date();
    await settleExpiredCampaigns({ now, limit: AUTO_SETTLE_BATCH_LIMIT });

    const activeCampaigns = await prisma.campaign.findMany({
        where: {
            status: CampaignStatus.ACTIVE,
            budget: { gt: 0 },
            OR: [{ start_date: null }, { start_date: { lte: now } }],
            AND: [{ OR: [{ end_date: null }, { end_date: { gte: now } }] }],
        },
        select: {
            id: true,
            title: true,
            description: true,
            image_url: true,
            target_url: true,
            creative_payload: true,
            geo_target: true,
            category: true,
            platform: true,
            device_target: true,
            budget: true,
            spent: true,
            bid_amount: true,
            billing_model: true,
            expected_ctr: true,
            daily_impression_cap: true,
            delivery_schedule: true,
            schedule_mode: true,
            ad_size: true,
            start_date: true,
            end_date: true,
        },
        orderBy: { bid_amount: 'desc' },
    });

    const filtered = activeCampaigns.filter((campaign) => campaign.budget - campaign.spent > 0);
    await setCache(CAMPAIGNS_CACHE_KEY, filtered, 300);

    return filtered;
}

/** Read-only snapshot scoped to the owning advertiser. */
export async function getAdvertiserCampaignPacing(campaignId: string, advertiserId: string) {
    const campaign = await prisma.campaign.findFirst({
        where: { id: campaignId, advertiser_id: advertiserId },
        select: {
            id: true, status: true, budget: true, spent: true,
            start_date: true, end_date: true, schedule_mode: true,
        },
    });
    if (!campaign) return null;
    return {
        campaign_id: campaign.id,
        status: campaign.status,
        schedule_mode: campaign.schedule_mode,
        start_date: campaign.start_date,
        end_date: campaign.end_date,
        ...describeCampaignPacing(campaign),
    };
}
