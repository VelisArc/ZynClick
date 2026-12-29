import { budgetPacingMultiplier } from '../utils/campaign-pacing';
import crypto from 'crypto';
import { attachConversionClickId } from '../lib/conversion-attribution';
import { matchesInventoryDomainPolicy } from '../lib/inventory-domain-policy';
import { frequencyReservationKey, parseCampaignFrequencyPolicy } from '../lib/campaign-frequency-policy';
import { reserveCampaignCharge, runCampaignBillingTransaction, utcSpendDay } from './campaign-daily-spend.service';
import { consumeSharedWindow, reserveSharedWindow } from '../lib/window-counter';
import { constants as fsConstants } from 'fs';
import { access } from 'fs/promises';
import { hasUploadObject, usesObjectStorage } from './upload-storage.service';
import { basename, resolve, sep } from 'path';
import {
    AdCategory,
    AdUnitDeliveryMode,
    AdUnitCreativePreference,
    CampaignBillingModel,
    CampaignStatus,
    DeviceTarget,
    InventoryPlatform,
    PaymentStatus,
    PaymentType,
    PublisherStatus,
    Prisma,
} from '@prisma/client';
import {
    CREATIVE_MODE_IMAGE_ONLY,
    CREATIVE_MODE_IMAGE_WITH_LINK,
    detectCreativeMode,
    isBannerOnlyTargetUrl,
    toPublicTargetUrl,
} from '../constants/campaign';
import {
    CPC_CLICK_PRICE_MULTIPLIER,
    CREATIVE_AD_PRICE_MULTIPLIER,
    MIN_CLICK_COST_INR,
    MIN_IMPRESSION_COST_INR,
    PUBLISHER_REVENUE_RATE,
} from '../constants/monetization';
import { getCache, redis, setCache } from '../lib/redis';
import prisma from '../lib/prisma';
import { buildRetentionUntil, withLedgerMetadata } from './payment-ledger.service';
import {
    getShadowRankingScoreOptions,
    isShadowRankingEnabled,
    recordOptimizerDecisionEvent,
    recordOptimizerFeedbackEvent,
} from './optimizer.service';
import { queueOptimizerTrainingSignal } from './optimizer-offline-queue.service';
import {
    RealtimeModelSignal,
    scoreCampaignBatch,
    trainRealtimeModel,
} from './realtime-model.service';

import { isWithinDeliverySchedule } from '../lib/delivery-schedule';
const ACTIVE_CAMPAIGNS_KEY = 'active_campaigns:inventory_domain_policy_v1';
const CACHE_TTL = 300;
const EMPTY_ACTIVE_CAMPAIGNS_CACHE_TTL = 30;
const DEFAULT_EXPLORATION_RATE = 0.10;
const DEFAULT_SOFTMAX_TEMPERATURE = 0.30;
const DEFAULT_CANDIDATE_POOL_SIZE = 8;
const DEFAULT_DYNAMIC_EXPLORATION_BOOST = 0.24;
const DEFAULT_THOMPSON_EXPLORE_SHARE = 0.78;
const DEFAULT_UCB_SCORE_WEIGHT = 0.28;
const DEFAULT_IP_CAP_PER_WINDOW = 40;
const DEFAULT_IP_CAP_WINDOW_SECONDS = 60;
const DEFAULT_CLICK_CAP_PER_WINDOW = 8;
const DEFAULT_CLICK_CAP_WINDOW_SECONDS = 60;
const DEFAULT_RECENT_CAMPAIGN_COOLDOWN_SECONDS = 45;
const DEFAULT_VISITOR_CAMPAIGN_CAP_PER_WINDOW = 2;
const DEFAULT_VISITOR_CAP_WINDOW_SECONDS = 86400;
const DEFAULT_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW = 2;
const DEFAULT_NETWORK_USER_CAP_WINDOW_SECONDS = 24 * 60 * 60;
const DEFAULT_NETWORK_PROFILE_TTL_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_CREATIVE_FATIGUE_WINDOW_SECONDS = 48 * 60 * 60;
const DEFAULT_PLACEMENT_MEMORY_WINDOW_SECONDS = 14 * 24 * 60 * 60;
const DEFAULT_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS = 21 * 24 * 60 * 60;
const DEFAULT_BID_LANDSCAPE_MEMORY_WINDOW_SECONDS = 21 * 24 * 60 * 60;
const DEFAULT_BID_LANDSCAPE_EMA_ALPHA = 0.24;
const DEFAULT_PRICING_RANDOM_MIN = 0.85;
const DEFAULT_PRICING_RANDOM_MAX = 1.15;
const NO_FILL_LOG_SAMPLE_RATE = 0.05;
const ALLOW_AD_DEBUG_META =
    String(process.env.ALLOW_AD_DEBUG_META || 'false').toLowerCase() === 'true';
const IS_PRODUCTION = String(process.env.NODE_ENV || 'development').toLowerCase() === 'production';
const UPLOAD_DIR = process.env.UPLOAD_DIR
    ? resolve(process.env.UPLOAD_DIR)
    : resolve(process.cwd(), 'uploads');
const UPLOAD_ROUTE_PREFIX = '/uploads/';
const LOCAL_UPLOAD_CACHE_TTL_MS = 60_000;
const MAX_UPLOAD_FILE_CACHE_ENTRIES = 1000;
const AD_UNIT_RESOLUTION_CACHE_TTL_MS = Math.max(
    Number.parseInt(process.env.AD_UNIT_RESOLUTION_CACHE_TTL_MS || '30000', 10) || 30000,
    1000
);
const AD_UNIT_NEGATIVE_CACHE_TTL_MS = Math.max(
    Number.parseInt(process.env.AD_UNIT_NEGATIVE_CACHE_TTL_MS || '5000', 10) || 5000,
    1000
);
const MAX_AD_UNIT_RESOLUTION_CACHE_ENTRIES = Math.max(
    Number.parseInt(process.env.MAX_AD_UNIT_RESOLUTION_CACHE_ENTRIES || '5000', 10) || 5000,
    200
);
const STRICT_LOCAL_UPLOAD_FILE_CHECK =
    String(
        process.env.STRICT_LOCAL_UPLOAD_FILE_CHECK || (IS_PRODUCTION ? 'true' : 'true')
    ).toLowerCase() === 'true';

type CachedUploadLookup = {
    exists: boolean;
    expiresAt: number;
};

const localUploadFileCache = new Map<string, CachedUploadLookup>();

function trimLocalUploadCache() {
    if (localUploadFileCache.size <= MAX_UPLOAD_FILE_CACHE_ENTRIES) {
        return;
    }

    const entries = Array.from(localUploadFileCache.entries()).sort(
        (a, b) => a[1].expiresAt - b[1].expiresAt
    );
    const removeCount = localUploadFileCache.size - MAX_UPLOAD_FILE_CACHE_ENTRIES;
    for (let i = 0; i < removeCount; i += 1) {
        localUploadFileCache.delete(entries[i][0]);
    }
}

function parseHostFromBaseUrl(value: string | undefined): string | null {
    const raw = String(value || '').trim();
    if (!raw) {
        return null;
    }

    try {
        return new URL(raw).host.toLowerCase();
    } catch {
        return null;
    }
}

const LOCAL_UPLOAD_HOSTS = new Set(
    [
        parseHostFromBaseUrl(process.env.PUBLIC_API_URL),
        parseHostFromBaseUrl(process.env.APP_BASE_URL),
        parseHostFromBaseUrl(process.env.PUBLIC_BASE_URL),
        !IS_PRODUCTION ? 'localhost:3000' : null,
        !IS_PRODUCTION ? '127.0.0.1:3000' : null,
    ].filter((value): value is string => Boolean(value))
);

function isKnownLocalUploadHost(host: string): boolean {
    const normalized = host.trim().toLowerCase();
    if (!normalized) {
        return false;
    }

    if (LOCAL_UPLOAD_HOSTS.has(normalized)) {
        return true;
    }

    if (!IS_PRODUCTION && (normalized.startsWith('localhost:') || normalized.startsWith('127.0.0.1:'))) {
        return true;
    }

    return false;
}

function resolveUploadFilenameFromUrl(imageUrl: string): string | null {
    try {
        const parsed = new URL(imageUrl);
        if (!isKnownLocalUploadHost(parsed.host)) {
            return null;
        }

        if (!parsed.pathname.startsWith(UPLOAD_ROUTE_PREFIX)) {
            return null;
        }

        const rawFilename = decodeURIComponent(parsed.pathname.slice(UPLOAD_ROUTE_PREFIX.length));
        const filename = basename(rawFilename);
        if (!filename || !/^[A-Za-z0-9._-]+$/.test(filename)) {
            return null;
        }

        return filename;
    } catch {
        return null;
    }
}

function resolveSafeUploadPath(filename: string): string | null {
    const target = resolve(UPLOAD_DIR, filename);
    const normalizedUploadDir = `${UPLOAD_DIR}${sep}`;
    if (target === UPLOAD_DIR || target.startsWith(normalizedUploadDir)) {
        return target;
    }

    return null;
}

async function doesLocalUploadExist(filename: string): Promise<boolean> {
    const now = Date.now();
    const cached = localUploadFileCache.get(filename);
    if (cached && cached.expiresAt > now) {
        return cached.exists;
    }

    const safePath = resolveSafeUploadPath(filename);
    if (!safePath) {
        return false;
    }

    let exists = false;
    try {
        await access(safePath, fsConstants.R_OK);
        exists = true;
    } catch {
        // Missing local upload file; candidate will be skipped.
    }
    if (!exists && usesObjectStorage()) {
        try {
            exists = await hasUploadObject(filename);
        } catch {
            // Do not cache a storage outage as a missing creative.
            return false;
        }
    }

    localUploadFileCache.set(filename, {
        exists,
        expiresAt: now + LOCAL_UPLOAD_CACHE_TTL_MS,
    });
    trimLocalUploadCache();
    return exists;
}

function escapeSvgText(value: string): string {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .trim()
        .slice(0, 80);
}

function buildFallbackCreativeDataUri(title: string): string {
    const safeTitle = escapeSvgText(title) || 'Sponsored';
    const subtitle = 'Creative is syncing. Ad delivery is active.';
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='628' viewBox='0 0 1200 628'><defs><linearGradient id='bg' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#0f172a'/><stop offset='100%' stop-color='#1e293b'/></linearGradient></defs><rect width='1200' height='628' fill='url(#bg)'/><rect x='32' y='32' width='1136' height='564' rx='24' fill='#111827' stroke='#334155' stroke-width='2'/><text x='72' y='220' fill='#f8fafc' font-size='58' font-family='Arial, sans-serif' font-weight='700'>${safeTitle}</text><text x='72' y='294' fill='#cbd5e1' font-size='34' font-family='Arial, sans-serif'>${subtitle}</text><text x='72' y='528' fill='#94a3b8' font-size='28' font-family='Arial, sans-serif'>ZynClick</text></svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

type ResolvedCreativeAsset = {
    available: boolean;
    imageUrl: string | null;
    usedPlaceholder: boolean;
};

async function resolveCreativeAsset(
    imageUrl: string | null,
    campaignTitle: string
): Promise<ResolvedCreativeAsset> {
    if (!imageUrl) {
        return {
            available: true,
            imageUrl: buildFallbackCreativeDataUri(campaignTitle),
            usedPlaceholder: true,
        };
    }

    let parsed: URL;
    try {
        parsed = new URL(imageUrl);
    } catch {
        return {
            available: true,
            imageUrl: buildFallbackCreativeDataUri(campaignTitle),
            usedPlaceholder: true,
        };
    }

    if (parsed.protocol === 'data:') {
        return {
            available: true,
            imageUrl,
            usedPlaceholder: false,
        };
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
        return {
            available: true,
            imageUrl: buildFallbackCreativeDataUri(campaignTitle),
            usedPlaceholder: true,
        };
    }

    const localUploadFilename = resolveUploadFilenameFromUrl(imageUrl);
    if (!localUploadFilename) {
        return {
            available: true,
            imageUrl,
            usedPlaceholder: false,
        };
    }

    if (!STRICT_LOCAL_UPLOAD_FILE_CHECK) {
        return {
            available: true,
            imageUrl,
            usedPlaceholder: false,
        };
    }

    const exists = await doesLocalUploadExist(localUploadFilename);
    if (exists) {
        return {
            available: true,
            imageUrl,
            usedPlaceholder: false,
        };
    }

    return {
        available: true,
        imageUrl: buildFallbackCreativeDataUri(campaignTitle),
        usedPlaceholder: true,
    };
}

function logAdServiceError(scope: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err || 'unknown error');
    if (IS_PRODUCTION) {
        console.warn(`${scope}: ${message}`);
        return;
    }

    console.warn(`${scope}:`, err);
}

function logNoFill(reason: string, details: Record<string, unknown>): void {
    if (Math.random() > NO_FILL_LOG_SAMPLE_RATE) {
        return;
    }

    try {
        console.warn(
            JSON.stringify({
                scope: 'ad_serve_no_fill',
                reason,
                ...details,
            })
        );
    } catch (err) {
        logAdServiceError('Ad no-fill diagnostics logging failed', err);
    }
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function toFiniteNumber(value: string | undefined, fallback: number): number {
    const parsed = Number.parseFloat(String(value || '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
}

function toFiniteInteger(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(String(value || '').trim(), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

const AD_EXPLORATION_RATE = clamp(
    toFiniteNumber(process.env.AD_EXPLORATION_RATE, DEFAULT_EXPLORATION_RATE),
    0,
    0.5
);
const AD_SOFTMAX_TEMPERATURE = clamp(
    toFiniteNumber(process.env.AD_SOFTMAX_TEMPERATURE, DEFAULT_SOFTMAX_TEMPERATURE),
    0.05,
    5
);
const AD_CANDIDATE_POOL_SIZE = clamp(
    toFiniteInteger(process.env.AD_CANDIDATE_POOL_SIZE, DEFAULT_CANDIDATE_POOL_SIZE),
    1,
    200
);
const AD_DYNAMIC_EXPLORATION_BOOST = clamp(
    toFiniteNumber(process.env.AD_DYNAMIC_EXPLORATION_BOOST, DEFAULT_DYNAMIC_EXPLORATION_BOOST),
    0,
    0.6
);
const AD_THOMPSON_EXPLORE_SHARE = clamp(
    toFiniteNumber(process.env.AD_THOMPSON_EXPLORE_SHARE, DEFAULT_THOMPSON_EXPLORE_SHARE),
    0,
    1
);
const AD_UCB_SCORE_WEIGHT = clamp(
    toFiniteNumber(process.env.AD_UCB_SCORE_WEIGHT, DEFAULT_UCB_SCORE_WEIGHT),
    0,
    3
);
const AD_IP_CAP_PER_WINDOW = (() => {
    const raw = toFiniteInteger(process.env.AD_IP_CAP_PER_WINDOW, DEFAULT_IP_CAP_PER_WINDOW);
    return raw <= 0 ? 0 : clamp(raw, 1, 1_000_000);
})();
const AD_IP_CAP_WINDOW_SECONDS = clamp(
    toFiniteInteger(process.env.AD_IP_CAP_WINDOW_SECONDS, DEFAULT_IP_CAP_WINDOW_SECONDS),
    10,
    3600
);
const AD_CLICK_CAP_PER_WINDOW = (() => {
    const raw = toFiniteInteger(process.env.AD_CLICK_CAP_PER_WINDOW, DEFAULT_CLICK_CAP_PER_WINDOW);
    return raw <= 0 ? 0 : clamp(raw, 1, 1_000_000);
})();
const AD_CLICK_CAP_WINDOW_SECONDS = clamp(
    toFiniteInteger(process.env.AD_CLICK_CAP_WINDOW_SECONDS, DEFAULT_CLICK_CAP_WINDOW_SECONDS),
    10,
    3600
);
const AD_RECENT_CAMPAIGN_COOLDOWN_SECONDS = (() => {
    const raw = toFiniteInteger(
        process.env.AD_RECENT_CAMPAIGN_COOLDOWN_SECONDS,
        DEFAULT_RECENT_CAMPAIGN_COOLDOWN_SECONDS
    );
    return raw <= 0 ? 0 : clamp(raw, 10, 3600);
})();
const AD_VISITOR_CAMPAIGN_CAP_PER_WINDOW = (() => {
    const raw = toFiniteInteger(
        process.env.AD_VISITOR_CAMPAIGN_CAP_PER_WINDOW,
        DEFAULT_VISITOR_CAMPAIGN_CAP_PER_WINDOW
    );
    return raw <= 0 ? 0 : clamp(raw, 1, 1_000_000);
})();
const AD_VISITOR_CAP_WINDOW_SECONDS = clamp(
    toFiniteInteger(process.env.AD_VISITOR_CAP_WINDOW_SECONDS, DEFAULT_VISITOR_CAP_WINDOW_SECONDS),
    300,
    7 * 24 * 60 * 60
);
const AD_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW = (() => {
    const raw = toFiniteInteger(
        process.env.AD_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW,
        DEFAULT_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW
    );
    return raw <= 0 ? 0 : clamp(raw, 1, 1_000_000);
})();
const AD_NETWORK_USER_CAP_WINDOW_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_NETWORK_USER_CAP_WINDOW_SECONDS,
        DEFAULT_NETWORK_USER_CAP_WINDOW_SECONDS
    ),
    3600,
    90 * 24 * 60 * 60
);
const AD_NETWORK_PROFILE_TTL_SECONDS = clamp(
    toFiniteInteger(process.env.AD_NETWORK_PROFILE_TTL_SECONDS, DEFAULT_NETWORK_PROFILE_TTL_SECONDS),
    3600,
    180 * 24 * 60 * 60
);
const AD_CREATIVE_FATIGUE_WINDOW_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_CREATIVE_FATIGUE_WINDOW_SECONDS,
        DEFAULT_CREATIVE_FATIGUE_WINDOW_SECONDS
    ),
    3600,
    30 * 24 * 60 * 60
);
const AD_PLACEMENT_MEMORY_WINDOW_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_PLACEMENT_MEMORY_WINDOW_SECONDS,
        DEFAULT_PLACEMENT_MEMORY_WINDOW_SECONDS
    ),
    3600,
    60 * 24 * 60 * 60
);
const AD_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS,
        DEFAULT_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS
    ),
    3600,
    90 * 24 * 60 * 60
);
const AD_BID_LANDSCAPE_MEMORY_WINDOW_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_BID_LANDSCAPE_MEMORY_WINDOW_SECONDS,
        DEFAULT_BID_LANDSCAPE_MEMORY_WINDOW_SECONDS
    ),
    3600,
    90 * 24 * 60 * 60
);
const AD_BID_LANDSCAPE_EMA_ALPHA = clamp(
    toFiniteNumber(process.env.AD_BID_LANDSCAPE_EMA_ALPHA, DEFAULT_BID_LANDSCAPE_EMA_ALPHA),
    0.05,
    0.75
);
const AD_PRICING_RANDOM_MIN = clamp(
    toFiniteNumber(process.env.AD_PRICING_RANDOM_MIN, DEFAULT_PRICING_RANDOM_MIN),
    0.5,
    1.4
);
const AD_PRICING_RANDOM_MAX = clamp(
    toFiniteNumber(process.env.AD_PRICING_RANDOM_MAX, DEFAULT_PRICING_RANDOM_MAX),
    Math.max(AD_PRICING_RANDOM_MIN + 0.01, 0.7),
    1.9
);
const IMPRESSION_TOKEN_TTL_SECONDS = clamp(
    toFiniteInteger(process.env.AD_IMPRESSION_TOKEN_TTL_SECONDS, 900),
    60,
    3600
);
const VIEWABLE_IMPRESSION_DEDUPE_SECONDS = clamp(
    toFiniteInteger(process.env.AD_VIEWABLE_IMPRESSION_DEDUPE_SECONDS, 120),
    10,
    3600
);
const IMPRESSION_TOKEN_SECRET = String(
    process.env.AD_IMPRESSION_TOKEN_SECRET ||
        process.env.JWT_SECRET ||
        process.env.RECOVERY_API_KEY_SECRET ||
        'zynclick-impression-secret'
).trim();

interface CachedCampaign {
    id: string;
    title: string;
    description: string | null;
    image_url: string | null;
    target_url: string;
    creative_payload: Prisma.JsonValue | null;
    geo_target: string[];
    category: AdCategory;
    platform: InventoryPlatform;
    device_target: DeviceTarget;
    budget: number;
    spent: number;
    bid_amount: number;
    billing_model: CampaignBillingModel;
    expected_ctr: number | null;
    daily_impression_cap: number | null;
    delivery_schedule?: string | null;
    schedule_mode: 'ONE_TIME' | 'LONG_RUNNING';
    ad_size: string;
    start_date: string | Date | null;
    end_date: string | Date | null;
}

let activeCampaignsRefreshInFlight: Promise<CachedCampaign[]> | null = null;

async function loadActiveCampaignsFromDatabase(now: Date): Promise<CachedCampaign[]> {
    return prisma.campaign.findMany({
        where: {
            status: CampaignStatus.ACTIVE,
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
}

async function getActiveCampaignsForServe(): Promise<CachedCampaign[]> {
    const cachedCampaigns = await getCache<CachedCampaign[]>(ACTIVE_CAMPAIGNS_KEY);
    if (Array.isArray(cachedCampaigns)) {
        return cachedCampaigns;
    }

    if (activeCampaignsRefreshInFlight) {
        return activeCampaignsRefreshInFlight;
    }

    activeCampaignsRefreshInFlight = (async () => {
        try {
            const freshCampaigns = await loadActiveCampaignsFromDatabase(new Date());
            await setCache(
                ACTIVE_CAMPAIGNS_KEY,
                freshCampaigns,
                freshCampaigns.length > 0 ? CACHE_TTL : EMPTY_ACTIVE_CAMPAIGNS_CACHE_TTL
            );
            return freshCampaigns;
        } catch (err) {
            logAdServiceError('Active campaign cache refresh error', err);
            return [];
        } finally {
            activeCampaignsRefreshInFlight = null;
        }
    })();

    return activeCampaignsRefreshInFlight;
}

type SelectionMode =
    | 'exploit_softmax'
    | 'explore_random'
    | 'explore_thompson'
    | 'fallback_ranked'
    | 'privacy_random';

type DecisionCandidate = {
    campaign: CachedCampaign;
    combinedScore: number;
    ruleScore: number;
    modelScore: number;
    predictedCtr: number | null;
    trustScore: number | null;
    confidence: number | null;
    explorationBonus: number | null;
    sampleSize: number | null;
    fatigueMultiplier: number;
    placementMemoryMultiplier: number;
    creativeVariantMultiplier: number;
    bidPressureMultiplier: number;
    pacingMultiplier: number;
    creativeVariantSignature: string;
};

type ContextPayload = {
    interests?: string[];
    consent?: boolean;
    search_terms?: string[];
    history_strength?: number;
    profile_vector?: Record<string, number>;
    locale?: string;
    timezone?: string;
};

type PersonalizationContext = {
    interests: string[];
    searchTerms: string[];
    behaviorVector: Record<string, number>;
    historyStrength: number;
    consent: boolean;
    locale: string | null;
    timezone: string | null;
};

type NetworkUserProfile = {
    vector: Record<string, number>;
    topInterests: string[];
    historyStrength: number;
    impressions: number;
    clicks: number;
    updatedAt: number;
};

const CATEGORY_KEYWORDS: Record<string, string[]> = {
    TECH: ['tech', 'software', 'cloud', 'ai', 'code', 'developer', 'saas'],
    FINANCE: ['finance', 'loan', 'credit', 'bank', 'stock', 'investment', 'insurance'],
    GAMING: ['gaming', 'game', 'esports', 'xbox', 'playstation', 'steam'],
    NEWS: ['news', 'headline', 'journal', 'media'],
    EDUCATION: ['education', 'course', 'study', 'school', 'college', 'academy'],
    ENTERTAINMENT: ['entertainment', 'movie', 'series', 'celebrity', 'music'],
    LIFESTYLE: ['lifestyle', 'fashion', 'beauty', 'home', 'decor'],
    HEALTH: ['health', 'wellness', 'fitness', 'medical', 'clinic'],
    TRAVEL: ['travel', 'flight', 'hotel', 'tour', 'trip'],
    SPORTS: ['sport', 'football', 'cricket', 'tennis', 'basketball'],
    ECOMMERCE: ['shop', 'store', 'cart', 'product', 'sale', 'checkout'],
    FOOD: ['food', 'recipe', 'restaurant', 'delivery', 'kitchen'],
};

function normalizeCategoryToken(value: string): string | null {
    const normalized = String(value || '').trim().toUpperCase();
    return Object.prototype.hasOwnProperty.call(CATEGORY_KEYWORDS, normalized) ? normalized : null;
}

function normalizeSearchTerm(value: string): string | null {
    const normalized = String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '');
    if (normalized.length < 2 || normalized.length > 36) {
        return null;
    }
    return normalized;
}

function inferInterestsFromSearchTerms(searchTerms: string[]): string[] {
    if (!Array.isArray(searchTerms) || searchTerms.length === 0) {
        return [];
    }

    const joined = searchTerms.join(' ').toLowerCase();
    const inferred: string[] = [];
    for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
        if (keywords.some((keyword) => joined.includes(keyword))) {
            inferred.push(category);
        }
    }
    return inferred.slice(0, 5);
}

function normalizeBehaviorVector(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object') {
        return {};
    }

    const result: Record<string, number> = {};
    for (const [rawCategory, rawScore] of Object.entries(value as Record<string, unknown>)) {
        const category = normalizeCategoryToken(rawCategory);
        if (!category) {
            continue;
        }
        const score = Number(rawScore);
        if (!Number.isFinite(score)) {
            continue;
        }
        result[category] = clamp(score, 0, 1);
    }
    return result;
}

function topBehaviorInterests(behaviorVector: Record<string, number>): string[] {
    return Object.entries(behaviorVector)
        .filter(([, score]) => Number.isFinite(score) && score >= 0.08)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .slice(0, 4)
        .map(([category]) => category);
}

function mergeBehaviorVectors(
    primary: Record<string, number>,
    secondary: Record<string, number>
): Record<string, number> {
    const result: Record<string, number> = {};
    const categories = new Set<string>([
        ...Object.keys(primary || {}),
        ...Object.keys(secondary || {}),
    ]);
    for (const category of categories) {
        const normalized = normalizeCategoryToken(category);
        if (!normalized) {
            continue;
        }
        const primaryScore = clamp(Number(primary?.[normalized] || 0), 0, 1);
        const secondaryScore = clamp(Number(secondary?.[normalized] || 0), 0, 1);
        if (primaryScore <= 0 && secondaryScore <= 0) {
            continue;
        }
        result[normalized] = clamp(
            Number((primaryScore * 0.55 + secondaryScore * 0.45).toFixed(4)),
            0,
            1
        );
    }
    return result;
}

type TrainingContext = Omit<RealtimeModelSignal, 'label'>;

type BillingSignal = {
    predictedCtr?: number | null;
    trustScore?: number | null;
    confidence?: number | null;
    modelScore?: number | null;
    seed: string;
};

type BillingEventType = 'impression' | 'click';

type ImpressionTokenPayload = {
    cid: string;
    uid: string;
    n: string;
    exp: number;
    d?: DeviceTarget;
    p?: number | null;
    t?: number | null;
    c?: number | null;
    m?: number | null;
    i?: string[];
    b?: number;
};

type ClickContextPayload = {
    cid: string;
    uid: string;
    i?: string[];
    h?: number;
    n: string;
    exp: number;
};

type ResolvedAdUnit = {
    id: string;
    name: string;
    size: string;
    category: AdCategory;
    platform: InventoryPlatform;
    placement: string | null;
    ads_per_page: number;
    creative_preference: AdUnitCreativePreference;
    delivery_mode: AdUnitDeliveryMode;
    refresh_interval_seconds: number;
    active_from: Date | null;
    active_until: Date | null;
    publisher: {
        user_id: string;
        domain: string;
        status: PublisherStatus;
        domain_verified: boolean;
        verification_method: string | null;
        integration_code: string | null;
    };
};

type CachedAdUnitResolution = {
    value: ResolvedAdUnit | null;
    expiresAt: number;
};

const adUnitResolutionCache = new Map<string, CachedAdUnitResolution>();

export function invalidateAdUnitResolutionCache(): void {
    adUnitResolutionCache.clear();
}

function adUnitResolutionCacheKey(input: {
    adUnitId?: string;
    siteCode?: string;
    platform: InventoryPlatform;
    requestHost: string | null;
    preferredSize: string | null;
    slot?: string;
}): string {
    const id = String(input.adUnitId || '').trim().slice(0, 128) || 'na';
    const code = String(input.siteCode || '').trim().slice(0, 96) || 'na';
    const host = String(input.requestHost || '').trim().toLowerCase().slice(0, 160) || 'na';
    const platform = String(input.platform || 'WEB').trim().toUpperCase();
    const size = String(input.preferredSize || '').trim().toLowerCase().slice(0, 32) || 'na';
    const slot = String(input.slot || '').trim().toLowerCase().slice(0, 96) || 'na';
    return `v1|${id}|${code}|${platform}|${host}|${size}|${slot}`;
}

function pruneAdUnitResolutionCache(nowMs: number): void {
    for (const [key, entry] of adUnitResolutionCache.entries()) {
        if (!entry || entry.expiresAt <= nowMs) {
            adUnitResolutionCache.delete(key);
        }
    }

    if (adUnitResolutionCache.size <= MAX_AD_UNIT_RESOLUTION_CACHE_ENTRIES) {
        return;
    }

    const entries = Array.from(adUnitResolutionCache.entries()).sort(
        (a, b) => a[1].expiresAt - b[1].expiresAt
    );
    const removeCount = adUnitResolutionCache.size - MAX_AD_UNIT_RESOLUTION_CACHE_ENTRIES;
    for (let i = 0; i < removeCount; i += 1) {
        adUnitResolutionCache.delete(entries[i][0]);
    }
}

function readCachedAdUnitResolution(cacheKey: string): ResolvedAdUnit | null | undefined {
    const nowMs = Date.now();
    const entry = adUnitResolutionCache.get(cacheKey);
    if (!entry) {
        return undefined;
    }
    if (entry.expiresAt <= nowMs) {
        adUnitResolutionCache.delete(cacheKey);
        return undefined;
    }
    return entry.value;
}

function writeCachedAdUnitResolution(cacheKey: string, value: ResolvedAdUnit | null): void {
    const nowMs = Date.now();
    const ttlMs = value ? AD_UNIT_RESOLUTION_CACHE_TTL_MS : AD_UNIT_NEGATIVE_CACHE_TTL_MS;
    adUnitResolutionCache.set(cacheKey, {
        value,
        expiresAt: nowMs + ttlMs,
    });
    pruneAdUnitResolutionCache(nowMs);
}

function roundCurrencyPrecision(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    return Number.parseFloat(value.toFixed(6));
}

function normalizeBillingModel(value: unknown): CampaignBillingModel {
    return String(value || CampaignBillingModel.CPM).toUpperCase() === CampaignBillingModel.CPC
        ? CampaignBillingModel.CPC
        : CampaignBillingModel.CPM;
}

function splitBilledAmount(amount: number): { publisherShare: number; platformFee: number } {
    const safeAmount = roundCurrencyPrecision(Math.max(amount, 0));
    const publisherShare = roundCurrencyPrecision(safeAmount * PUBLISHER_REVENUE_RATE);
    const platformFee = roundCurrencyPrecision(Math.max(safeAmount - publisherShare, 0));
    return { publisherShare, platformFee };
}

function deterministicFairRandom(seed: string): number {
    const safeSeed = String(seed || 'zynclick');
    const digest = crypto.createHash('sha256').update(safeSeed).digest();
    const intValue = digest.readUInt32BE(0);
    const ratio = intValue / 0xffffffff;
    return AD_PRICING_RANDOM_MIN + ratio * (AD_PRICING_RANDOM_MAX - AD_PRICING_RANDOM_MIN);
}

function dynamicPricingMultiplier(signal: BillingSignal): number {
    const confidence = clampScore(Number(signal.confidence || 0), 0, 1);
    const predictedCtr = clampScore(Number(signal.predictedCtr || 0.0008), 0.0002, 0.35);
    const trustScore = clampScore(Number(signal.trustScore || 1), 1, 100);
    const modelScore = clampScore(Number(signal.modelScore || 0), 0, 10000);
    const fairRandom = deterministicFairRandom(signal.seed);
    const aiMultiplier = clampScore(
        0.78 + predictedCtr * 5.2 + (trustScore / 100) * 0.32 + Math.log1p(modelScore) / 22,
        0.72,
        1.95
    );

    // Blend fairness randomization with AI confidence so cold-start traffic is still billable.
    const blended = fairRandom * (1 - confidence) + aiMultiplier * confidence;
    return clampScore(blended, 0.7, 2.1);
}

function baseImpressionCharge(campaign: { bid_amount: number }): number {
    const bidBased = roundCurrencyPrecision(Math.max(Number(campaign.bid_amount || 0), 0) / 1000);
    return Math.max(MIN_IMPRESSION_COST_INR, bidBased);
}

function fairImpressionFloorCharge(
    campaign: { bid_amount: number },
    signal: BillingSignal
): number {
    const bidAmount = Math.max(Number(campaign.bid_amount || 0), 0);
    const bidLift = clampScore(bidAmount / 140, 0, 1.35);
    const confidence = clampScore(Number(signal.confidence || 0), 0, 1);
    const trust = clampScore(Number(signal.trustScore || 1), 1, 100) / 100;
    const predictedCtr = clampScore(Number(signal.predictedCtr || 0.0008), 0.0002, 0.35);
    const ctrLift = clampScore(predictedCtr * 4.2, 0.02, 0.8);
    const floorMultiplier = clampScore(
        1 + bidLift * 0.32 + confidence * 0.22 + trust * 0.18 + ctrLift * 0.28,
        1,
        2.1
    );
    return roundCurrencyPrecision(MIN_IMPRESSION_COST_INR * floorMultiplier);
}

function minimumBudgetToServe(campaign: { billing_model: CampaignBillingModel }): number {
    return normalizeBillingModel(campaign.billing_model) === CampaignBillingModel.CPC
        ? MIN_CLICK_COST_INR
        : MIN_IMPRESSION_COST_INR;
}

function normalizeCreativeMediaType(value: unknown): 'IMAGE' | 'GIF' | 'VIDEO' {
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

function campaignCreativeMediaType(
    payload: Prisma.JsonValue | Record<string, unknown> | null | undefined
): 'IMAGE' | 'GIF' | 'VIDEO' {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return 'IMAGE';
    }
    return normalizeCreativeMediaType((payload as Record<string, unknown>).media_type);
}

function creativeMediaChargeMultiplier(mediaType?: string): number {
    const normalized = normalizeCreativeMediaType(mediaType);
    if (normalized === 'VIDEO') {
        return 1.35;
    }
    if (normalized === 'GIF') {
        return 1.12;
    }
    return 1;
}

function creativeModeChargeMultiplier(creativeMode?: string, mediaType?: string): number {
    const mode = String(creativeMode || '').trim().toUpperCase();
    if (mode === CREATIVE_MODE_IMAGE_ONLY || mode === CREATIVE_MODE_IMAGE_WITH_LINK) {
        return CREATIVE_AD_PRICE_MULTIPLIER * creativeMediaChargeMultiplier(mediaType);
    }
    return 1;
}

function resolveEventCharge(
    campaign: { bid_amount: number; billing_model: CampaignBillingModel },
    eventType: BillingEventType,
    signal: BillingSignal,
    creativeMode?: string,
    mediaType?: string
): number {
    const billingModel = normalizeBillingModel(campaign.billing_model);
    if (eventType === 'impression' && billingModel === CampaignBillingModel.CPC) {
        return 0;
    }
    if (eventType === 'click' && billingModel !== CampaignBillingModel.CPC) {
        return 0;
    }

    const base = baseImpressionCharge(campaign);
    const multiplier = dynamicPricingMultiplier(signal);
    const creativeMultiplier = creativeModeChargeMultiplier(creativeMode, mediaType);
    if (eventType === 'click') {
        const clickCharge = roundCurrencyPrecision(
            base * CPC_CLICK_PRICE_MULTIPLIER * multiplier * creativeMultiplier
        );
        return Math.max(MIN_CLICK_COST_INR, clickCharge);
    }

    const impressionCharge = roundCurrencyPrecision(base * multiplier * creativeMultiplier);
    const fairFloor = fairImpressionFloorCharge(campaign, signal);
    return Math.max(MIN_IMPRESSION_COST_INR, fairFloor, impressionCharge);
}

function encodeImpressionToken(payload: ImpressionTokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = crypto
        .createHmac('sha256', IMPRESSION_TOKEN_SECRET)
        .update(body)
        .digest('base64url');
    return `${body}.${signature}`;
}

import { streamAdEvent } from './events.service';

function decodeImpressionToken(rawToken: string): ImpressionTokenPayload | null {
    const token = String(rawToken || '').trim();
    if (!token || !token.includes('.')) {
        return null;
    }

    const parts = token.split('.');
    const [body, signature] = parts;
    if (parts.length !== 2 || !body || !signature) {
        return null;
    }

    const expectedSignature = crypto
        .createHmac('sha256', IMPRESSION_TOKEN_SECRET)
        .update(body)
        .digest('base64url');

    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);
    if (
        signatureBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
        return null;
    }

    try {
        const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<
            ImpressionTokenPayload
        >;
        const cid = String(parsed.cid || '').trim();
        const uid = String(parsed.uid || '').trim();
        const nonce = String(parsed.n || '').trim();
        const exp = Number(parsed.exp || 0);
        const deviceRaw = String(parsed.d || '').trim().toUpperCase();
        const device: DeviceTarget | undefined = ['MOBILE', 'DESKTOP', 'TABLET', 'ALL'].includes(
            deviceRaw
        )
            ? (deviceRaw as DeviceTarget)
            : undefined;

        if (!cid || !uid || !nonce || !Number.isFinite(exp) || exp <= 0) {
            return null;
        }

        if (Math.floor(Date.now() / 1000) > exp) {
            return null;
        }

        return {
            cid,
            uid,
            n: nonce,
            exp,
            d: device,
            p: Number.isFinite(Number(parsed.p)) ? Number(parsed.p) : null,
            t: Number.isFinite(Number(parsed.t)) ? Number(parsed.t) : null,
            c: Number.isFinite(Number(parsed.c)) ? Number(parsed.c) : null,
            m: Number.isFinite(Number(parsed.m)) ? Number(parsed.m) : null,
            ...(typeof parsed.b === 'number' && Number.isFinite(parsed.b) && parsed.b > 0
                ? { b: parsed.b } : {}),
            i: Array.isArray(parsed.i)
                ? parsed.i
                      .map((value) => normalizeCategoryToken(String(value)))
                      .filter((value): value is string => Boolean(value))
                      .slice(0, 6)
                : [],
        };
    } catch {
        return null;
    }
}

function encodeClickContext(payload: ClickContextPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = crypto
        .createHmac('sha256', IMPRESSION_TOKEN_SECRET)
        .update(`click:${body}`)
        .digest('base64url');
    return `${body}.${signature}`;
}

function decodeClickContext(rawToken?: string): ClickContextPayload | null {
    const token = String(rawToken || '').trim();
    if (!token || !token.includes('.')) {
        return null;
    }

    const parts = token.split('.');
    const [body, signature] = parts;
    if (parts.length !== 2 || !body || !signature) {
        return null;
    }

    const expectedSignature = crypto
        .createHmac('sha256', IMPRESSION_TOKEN_SECRET)
        .update(`click:${body}`)
        .digest('base64url');
    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);
    if (
        signatureBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
        return null;
    }

    try {
        const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<
            ClickContextPayload
        >;
        const exp = Number(parsed.exp || 0);
        if (!Number.isFinite(exp) || exp <= 0 || Math.floor(Date.now() / 1000) > exp) {
            return null;
        }

        const nonce = String(parsed.n || '').trim();
        const cid = String(parsed.cid || '').trim();
        const uid = String(parsed.uid || '').trim();
        if (!nonce || !cid || !uid) {
            return null;
        }

        const interests = Array.isArray(parsed.i)
            ? parsed.i
                  .map((value) => normalizeCategoryToken(String(value)))
                  .filter((value): value is string => Boolean(value))
                  .slice(0, 8)
            : [];

        return {
            cid,
            uid,
            i: interests,
            h: clamp(Number(parsed.h || 0), 0, 1),
            n: nonce,
            exp,
        };
    } catch {
        return null;
    }
}

const localEventNonces = new Map<string, number>();
const MAX_LOCAL_EVENT_NONCES = 10000;

async function reserveEventNonce(kind: string, nonce: string, expiresAt: number): Promise<boolean> {
    const safeNonce = String(nonce || '').trim();
    const now = Math.floor(Date.now() / 1000);
    if (!safeNonce || !Number.isFinite(expiresAt) || expiresAt < now) {
        return false;
    }

    const key = `ad:${kind}:${safeNonce}`;
    const ttl = Math.max(
        kind === 'viewable-impression' ? VIEWABLE_IMPRESSION_DEDUPE_SECONDS : 1,
        Math.ceil(expiresAt - now + 1)
    );
    try {
        const result = await redis.set(key, '1', 'EX', ttl, 'NX');
        return result === 'OK';
    } catch {
        // Production billing requires a shared replay guard.
        if (IS_PRODUCTION) return false;
        const nowMs = Date.now();
        for (const [entry, expiry] of localEventNonces) {
            if (expiry <= nowMs) localEventNonces.delete(entry);
        }
        if (localEventNonces.has(key) || localEventNonces.size >= MAX_LOCAL_EVENT_NONCES) {
            return false;
        }
        localEventNonces.set(key, nowMs + ttl * 1000);
        return true;
    }
}

function normalizeDeviceTarget(device?: string): DeviceTarget {
    const normalized = device?.trim().toUpperCase();

    if (
        normalized === 'MOBILE' ||
        normalized === 'DESKTOP' ||
        normalized === 'TABLET' ||
        normalized === 'ALL'
    ) {
        return normalized;
    }

    return 'DESKTOP';
}

function detectDeviceFromUserAgent(userAgent?: string): DeviceTarget {
    if (!userAgent) {
        return 'DESKTOP';
    }

    if (/Tablet|iPad|PlayBook|Silk/i.test(userAgent)) {
        return 'TABLET';
    }

    if (/Mobile|Android|iPhone|iPod/i.test(userAgent)) {
        return 'MOBILE';
    }

    return 'DESKTOP';
}

function normalizeCountry(country: string): string {
    const normalized = country.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(normalized) ? normalized : 'UNKNOWN';
}

function normalizeLocaleToken(value: unknown): string | null {
    const normalized = String(value || '')
        .trim()
        .replace(/_/g, '-');
    if (!normalized) {
        return null;
    }

    return /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,8}){0,4}$/.test(normalized) ? normalized : null;
}

function normalizeTimeZoneToken(value: unknown): string | null {
    const normalized = String(value || '').trim();
    if (!normalized) {
        return null;
    }

    return /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){1,4}$/.test(normalized)
        ? normalized
        : null;
}

function deriveCountryFromLocale(locale: string | null): string | null {
    if (!locale) {
        return null;
    }

    const parts = locale.split('-').filter(Boolean);
    for (let index = parts.length - 1; index >= 1; index -= 1) {
        const token = parts[index];
        if (/^[A-Za-z]{2}$/.test(token)) {
            return token.toUpperCase();
        }
    }

    return null;
}

const TIMEZONE_COUNTRY_HINTS = new Map<string, string>([
    ['ASIA/CALCUTTA', 'IN'],
    ['ASIA/KOLKATA', 'IN'],
    ['ASIA/KARACHI', 'PK'],
    ['ASIA/DHAKA', 'BD'],
    ['ASIA/DUBAI', 'AE'],
    ['ASIA/SINGAPORE', 'SG'],
    ['ASIA/JAKARTA', 'ID'],
    ['ASIA/BANGKOK', 'TH'],
    ['ASIA/TOKYO', 'JP'],
    ['ASIA/SEOUL', 'KR'],
    ['EUROPE/LONDON', 'GB'],
    ['EUROPE/BERLIN', 'DE'],
    ['EUROPE/PARIS', 'FR'],
    ['EUROPE/MADRID', 'ES'],
    ['AMERICA/NEW_YORK', 'US'],
    ['AMERICA/CHICAGO', 'US'],
    ['AMERICA/DENVER', 'US'],
    ['AMERICA/LOS_ANGELES', 'US'],
    ['AMERICA/PHOENIX', 'US'],
    ['AMERICA/ANCHORAGE', 'US'],
    ['PACIFIC/HONOLULU', 'US'],
    ['AMERICA/TORONTO', 'CA'],
    ['AMERICA/VANCOUVER', 'CA'],
    ['AUSTRALIA/SYDNEY', 'AU'],
    ['AUSTRALIA/MELBOURNE', 'AU'],
    ['PACIFIC/AUCKLAND', 'NZ'],
]);

function deriveCountryFromTimezone(timezone: string | null): string | null {
    if (!timezone) {
        return null;
    }

    return TIMEZONE_COUNTRY_HINTS.get(timezone.toUpperCase()) || null;
}

function resolveServeCountryCode(country: string, context: PersonalizationContext): string {
    const explicitCountry = normalizeCountry(country);
    if (explicitCountry !== 'UNKNOWN') {
        return explicitCountry;
    }

    const localeCountry = deriveCountryFromLocale(context.locale);
    if (localeCountry) {
        return localeCountry;
    }

    const timezoneCountry = deriveCountryFromTimezone(context.timezone);
    if (timezoneCountry) {
        return timezoneCountry;
    }

    return 'UNKNOWN';
}

function normalizeInventoryPlatform(platform?: string): InventoryPlatform {
    const normalized = platform?.trim().toUpperCase();
    return normalized === 'APP' ? 'APP' : 'WEB';
}

function normalizeAdSize(value?: string): string | null {
    if (!value) {
        return null;
    }

    const normalized = value.trim();
    return /^\d{2,4}x\d{2,4}$/i.test(normalized) ? normalized : null;
}

function decodeContext(contextEncoded?: string): PersonalizationContext {
    if (!contextEncoded) {
        return {
            interests: [],
            searchTerms: [],
            behaviorVector: {},
            historyStrength: 0,
            consent: false,
            locale: null,
            timezone: null,
        };
    }

    try {
        const decoded = Buffer.from(contextEncoded, 'base64').toString('utf8');
        const parsed = JSON.parse(decoded) as ContextPayload;
        const rawInterests = Array.isArray(parsed.interests) ? parsed.interests : [];
        const rawSearchTerms = Array.isArray(parsed.search_terms) ? parsed.search_terms : [];
        const interests = rawInterests
            .map((value) => normalizeCategoryToken(String(value)))
            .filter((value): value is string => Boolean(value));
        const searchTerms = rawSearchTerms
            .map((value) => normalizeSearchTerm(String(value)))
            .filter((value): value is string => Boolean(value))
            .slice(0, 8);
        const behaviorVector = normalizeBehaviorVector(parsed.profile_vector);
        const vectorInterests = topBehaviorInterests(behaviorVector);
        const inferredSearchInterests = inferInterestsFromSearchTerms(searchTerms);
        const mergedInterests = Array.from(
            new Set([...interests, ...inferredSearchInterests, ...vectorInterests])
        ).slice(0, 8);

        return {
            interests: mergedInterests,
            searchTerms,
            behaviorVector,
            historyStrength: clamp(Number(parsed.history_strength || 0), 0, 1),
            consent: parsed.consent === true,
            locale: normalizeLocaleToken(parsed.locale),
            timezone: normalizeTimeZoneToken(parsed.timezone),
        };
    } catch {
        return {
            interests: [],
            searchTerms: [],
            behaviorVector: {},
            historyStrength: 0,
            consent: false,
            locale: null,
            timezone: null,
        };
    }
}

function readHostFromUrl(urlValue?: string) {
    if (!urlValue) {
        return null;
    }

    try {
        return new URL(urlValue).hostname.toLowerCase();
    } catch {
        return null;
    }
}

function readHostFromToken(rawHost?: string): string | null {
    const token = String(rawHost || '')
        .trim()
        .toLowerCase()
        .replace(/\.$/, '');
    if (!token) {
        return null;
    }

    const withoutPort = token.split(':')[0];
    if (!/^[a-z0-9.-]+$/.test(withoutPort)) {
        return null;
    }

    return withoutPort;
}

function inferInterestsFromUrl(urlValue?: string): string[] {
    if (!urlValue) {
        return [];
    }

    try {
        const parsed = new URL(urlValue);
        const source = `${parsed.hostname} ${parsed.pathname} ${parsed.search}`.toLowerCase();
        const inferred: string[] = [];
        for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
            if (keywords.some((keyword) => source.includes(keyword))) {
                inferred.push(category);
            }
        }
        return inferred.slice(0, 4);
    } catch {
        return [];
    }
}

function inferSearchTermsFromUrl(urlValue?: string): string[] {
    if (!urlValue) {
        return [];
    }

    try {
        const parsed = new URL(urlValue);
        const keys = ['q', 'query', 'search', 's', 'keyword', 'term'];
        const rawTerms: string[] = [];
        for (const key of keys) {
            const value = parsed.searchParams.get(key);
            if (!value) {
                continue;
            }
            rawTerms.push(...value.split(/[\s,+/|;]+/g));
        }
        return Array.from(
            new Set(
                rawTerms
                    .map((value) => normalizeSearchTerm(value))
                    .filter((value): value is string => Boolean(value))
            )
        ).slice(0, 8);
    } catch {
        return [];
    }
}

function isDomainMatch(requestHost: string | null, domain: string) {
    if (!requestHost) {
        return false;
    }

    const normalizedDomain = domain.toLowerCase();
    return requestHost === normalizedDomain || requestHost.endsWith(`.${normalizedDomain}`);
}

function pickAdUnit(
    candidates: ResolvedAdUnit[],
    preferredSize: string | null,
    slot: string | undefined
): ResolvedAdUnit {
    let selected = candidates;

    if (preferredSize) {
        const sizeMatched = selected.filter((unit) => unit.size === preferredSize);
        if (sizeMatched.length > 0) {
            selected = sizeMatched;
        }
    }

    if (slot) {
        const normalizedSlot = slot.trim().toLowerCase();
        if (normalizedSlot.length > 0) {
            const slotMatched = selected.filter((unit) =>
                String(unit.placement || '')
                    .trim()
                    .toLowerCase()
                    .includes(normalizedSlot)
            );
            if (slotMatched.length > 0) {
                selected = slotMatched;
            }
        }
    }

    if (selected.length === 1) {
        return selected[0];
    }

    // Stable universal install code must resolve to the latest matching rule when
    // no explicit size/slot is provided, otherwise old delivery rules can randomly
    // override newer qty/refresh settings.
    if (!preferredSize && !slot && selected.length > 0) {
        const websiteDeliveryRule = selected.find((unit) =>
            String(unit.name || '')
                .trim()
                .toLowerCase()
                .endsWith('-delivery')
        );
        return websiteDeliveryRule || selected[0];
    }

    return selected[Math.floor(Math.random() * selected.length)];
}

async function resolveAdUnit(
    adUnitId: string | undefined,
    siteCode: string | undefined,
    platform: InventoryPlatform,
    requestHost: string | null,
    preferredSize: string | null,
    slot: string | undefined
): Promise<ResolvedAdUnit | null> {
    const cacheKey = adUnitResolutionCacheKey({
        adUnitId,
        siteCode,
        platform,
        requestHost,
        preferredSize,
        slot,
    });
    const cached = readCachedAdUnitResolution(cacheKey);
    if (cached !== undefined) {
        // Delivery controls may have changed on another API instance.
        if (cached && !await prisma.adUnit.findFirst({
            where: { id: cached.id, is_active: true, publisher_paused: false, is_archived: false },
            select: { id: true },
        })) return null;
        return cached;
    }

    if (!siteCode) {
        writeCachedAdUnitResolution(cacheKey, null);
        return null;
    }
    if (requestHost) {
        const allowedPublishers = await prisma.publisher.findMany({
            where: {
                integration_code: siteCode,
                status: PublisherStatus.APPROVED,
                domain_verified: true,
                is_archived: false,
                OR: [{ verification_method: null }, { verification_method: { not: 'AUTO' } }],
            },
            select: { domain: true },
            take: 100,
        });
        if (
            allowedPublishers.length === 0 ||
            !allowedPublishers.some((row) => isDomainMatch(requestHost, row.domain))
        ) {
            writeCachedAdUnitResolution(cacheKey, null);
            return null;
        }
    }

    const select = {
        id: true,
        name: true,
        size: true,
        category: true,
        platform: true,
        placement: true,
        ads_per_page: true,
        creative_preference: true,
        delivery_mode: true,
        refresh_interval_seconds: true,
        active_from: true,
        active_until: true,
        publisher: {
            select: {
                user_id: true,
                domain: true,
                status: true,
                domain_verified: true,
                verification_method: true,
                integration_code: true,
            },
        },
    } as const;

    if (adUnitId) {
        const adUnit = await prisma.adUnit.findFirst({
            where: {
                id: adUnitId,
                is_active: true,
                publisher_paused: false,
                is_archived: false,
                publisher: {
                    integration_code: siteCode,
                    is_archived: false,
                },
            },
            select,
        });

        if (!adUnit) {
            writeCachedAdUnitResolution(cacheKey, null);
            return null;
        }

        if (
            !adUnit.publisher.domain_verified ||
            adUnit.publisher.verification_method === 'AUTO' ||
            adUnit.publisher.status !== PublisherStatus.APPROVED ||
            !adUnit.publisher.integration_code
        ) {
            writeCachedAdUnitResolution(cacheKey, null);
            return null;
        }

        if (!isAdUnitWithinSchedule(adUnit, new Date())) {
            writeCachedAdUnitResolution(cacheKey, null);
            return null;
        }

        writeCachedAdUnitResolution(cacheKey, adUnit);
        return adUnit;
    }

    const now = new Date();
    const baseWhere: Prisma.AdUnitWhereInput = {
        is_active: true,
        publisher_paused: false,
        is_archived: false,
        platform,
        OR: [
            { delivery_mode: 'IMMEDIATE' },
            {
                delivery_mode: 'SCHEDULED',
                AND: [
                    { OR: [{ active_from: null }, { active_from: { lte: now } }] },
                    { OR: [{ active_until: null }, { active_until: { gte: now } }] },
                ],
            },
        ],
        publisher: {
            integration_code: siteCode,
            status: PublisherStatus.APPROVED,
            domain_verified: true,
            is_archived: false,
            OR: [{ verification_method: null }, { verification_method: { not: 'AUTO' } }],
        },
    };

    const lookups: Prisma.AdUnitWhereInput[] = [];
    if (preferredSize && slot) {
        lookups.push({
            ...baseWhere,
            size: preferredSize,
            placement: { contains: slot, mode: 'insensitive' },
        });
    }
    if (preferredSize) {
        lookups.push({ ...baseWhere, size: preferredSize });
    }
    if (slot) {
        lookups.push({
            ...baseWhere,
            placement: { contains: slot, mode: 'insensitive' },
        });
    }
    lookups.push(baseWhere);

    for (const where of lookups) {
        const candidates = await prisma.adUnit.findMany({
            where,
            select,
            orderBy: { created_at: 'desc' },
            take: 20,
        });

        if (candidates.length === 0) {
            continue;
        }

        const candidate = pickAdUnit(candidates, preferredSize, slot);

        if (!isAdUnitWithinSchedule(candidate, now)) {
            continue;
        }

        writeCachedAdUnitResolution(cacheKey, candidate);
        return candidate;
    }

    writeCachedAdUnitResolution(cacheKey, null);
    return null;
}

function campaignScore(
    campaign: CachedCampaign,
    adUnitCategory: AdCategory,
    contextInterests: string[]
): number {
    const billingModel = normalizeBillingModel(campaign.billing_model);
    let score =
        Number(campaign.bid_amount || 0) *
        (billingModel === CampaignBillingModel.CPC ? CPC_CLICK_PRICE_MULTIPLIER : 1);
    const category = String(campaign.category || 'GENERAL').toUpperCase();
    if (category === String(adUnitCategory).toUpperCase()) {
        score += 50;
    }

    if (contextInterests.includes(category)) {
        score += 30;
    }

    if (category === 'GENERAL') {
        score += 5;
    }

    return score;
}

function clampScore(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) {
        return min;
    }

    return Math.min(max, Math.max(min, value));
}

function normalizeExpectedCtrProbability(expectedCtr: number | null): number {
    if (!Number.isFinite(expectedCtr)) {
        return 0.0012;
    }

    const raw = Number(expectedCtr || 0);
    if (raw <= 0) {
        return 0.0012;
    }

    // expected_ctr is configured as percent in dashboard (e.g. 0.10 => 0.10%)
    const probability = raw >= 1 ? raw / 100 : raw / 100;
    return clampScore(probability, 0.0005, 0.22);
}

function campaignAssetMode(campaign: CachedCampaign): 'MEDIA' | 'TEXT_ONLY' {
    const payload = campaignCreativePayloadRecord(campaign);
    return String(payload.asset_mode || '')
        .trim()
        .toUpperCase() === 'TEXT_ONLY'
        ? 'TEXT_ONLY'
        : 'MEDIA';
}

function creativeVariantSignatureFromParts(
    payload: Record<string, unknown>,
    title: string | null | undefined,
    description: string | null | undefined
): string {
    const source = JSON.stringify({
        asset_mode: String(payload.asset_mode || 'MEDIA').trim().toUpperCase(),
        media_type: String(payload.media_type || 'IMAGE').trim().toUpperCase(),
        creative_mode: String(payload.creative_mode || '').trim().toUpperCase(),
        layout: String(payload.layout || '').trim().toUpperCase(),
        card_style: String(payload.card_style || '').trim().toUpperCase(),
        preview_theme: String(payload.preview_theme || '').trim().toUpperCase(),
        text_position: String(payload.text_position || '').trim().toUpperCase(),
        headline: String(payload.headline || title || '')
            .trim()
            .toLowerCase()
            .slice(0, 120),
        secondary_title: String(payload.secondary_title || '')
            .trim()
            .toLowerCase()
            .slice(0, 80),
        description: String(payload.description || description || '')
            .trim()
            .toLowerCase()
            .slice(0, 160),
        cta_label: String(payload.cta_label || '')
            .trim()
            .toLowerCase()
            .slice(0, 40),
    });
    return crypto.createHash('sha1').update(source).digest('hex').slice(0, 16);
}

function campaignCreativeVariantSignature(campaign: CachedCampaign): string {
    return creativeVariantSignatureFromParts(
        campaignCreativePayloadRecord(campaign),
        campaign.title,
        campaign.description
    );
}

function textAdDisplayUrl(targetUrl: string | null | undefined): string {
    const raw = String(targetUrl || '').trim();
    if (!raw) {
        return '';
    }
    try {
        const parsed = new URL(raw);
        const host = String(parsed.hostname || '').trim().replace(/^www\./i, '');
        if (!host) {
            return '';
        }
        const cleanPath = String(parsed.pathname || '/').replace(/\/+/g, '/').replace(/\/$/, '');
        const pathSegments =
            cleanPath && cleanPath !== '/' ? cleanPath.split('/').filter(Boolean).slice(0, 2) : [];
        return `https://${host}${pathSegments.length ? `/${pathSegments.join('/')}` : ''}`;
    } catch {
        return '';
    }
}

function textCreativeRankingMultiplier(params: {
    campaign: CachedCampaign;
    searchTerms: string[];
    contextInterests: string[];
    historyStrength: number;
}): number {
    if (campaignAssetMode(params.campaign) !== 'TEXT_ONLY') {
        return 1;
    }

    const payload = campaignCreativePayloadRecord(params.campaign);
    const headline = String(payload.headline || params.campaign.title || '').trim();
    const secondaryTitle = String(payload.secondary_title || '').trim();
    const description = String(payload.description || params.campaign.description || '').trim();
    const brandName = String(payload.brand_name || '').trim();
    const displayUrl = textAdDisplayUrl(params.campaign.target_url);
    const keywordBlob = [headline, secondaryTitle, description, brandName, displayUrl]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

    let multiplier = 0.9;
    if (headline) {
        multiplier += 0.14;
    }
    if (description) {
        multiplier += 0.16;
    }
    if (brandName) {
        multiplier += 0.04;
    }
    if (displayUrl) {
        multiplier += 0.04;
    }

    if (headline.length >= 14 && headline.length <= 72) {
        multiplier += 0.08;
    } else if (headline.length > 0 && headline.length < 8) {
        multiplier -= 0.1;
    }

    if (description.length >= 36 && description.length <= 180) {
        multiplier += 0.08;
    } else if (description.length > 0 && description.length < 16) {
        multiplier -= 0.12;
    }

    const normalizedTerms = Array.from(
        new Set(
            params.searchTerms
                .map((term) => normalizeSearchTerm(term))
                .filter((term): term is string => Boolean(term))
        )
    ).slice(0, 8);

    if (normalizedTerms.length > 0) {
        const hits = normalizedTerms.filter((term) => keywordBlob.includes(term)).length;
        const matchRatio = hits / normalizedTerms.length;
        multiplier += matchRatio * 0.26;
        if (hits === 0) {
            multiplier -= 0.1;
        }
    }

    const category = String(params.campaign.category || 'GENERAL').toUpperCase();
    const categoryKeywords = CATEGORY_KEYWORDS[category] || [];
    if (categoryKeywords.some((keyword) => keywordBlob.includes(keyword))) {
        multiplier += 0.07;
    }
    if (params.contextInterests.includes(category)) {
        multiplier += 0.04;
    }
    multiplier += clampScore(params.historyStrength, 0, 1) * 0.04;

    return clampScore(multiplier, 0.75, 1.45);
}

type CampaignPlacementPerformance = {
    fatigueImpressions: number;
    fatigueClicks: number;
    placementImpressions: number;
    placementClicks: number;
    variantImpressions: number;
    variantClicks: number;
};

type PlacementBidLandscape = {
    averageWinningBid: number;
    averagePoolBid: number;
    maxSeenBid: number;
    sampleCount: number;
    updatedAt: string;
};

function normalizePlacementMemoryToken(value: string | null | undefined): string {
    return String(value || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80);
}

function optimizerPlacementKey(
    slot: string | undefined,
    adUnit: { platform: InventoryPlatform; placement: string | null }
): string {
    const formatKey = deriveRequestedFormatKey(slot, adUnit) || 'DISPLAY';
    const placementToken =
        normalizePlacementMemoryToken(slot || adUnit.placement || formatKey) || formatKey;
    return `${String(adUnit.platform || 'WEB').toUpperCase()}:${formatKey}:${placementToken}`;
}

function creativeFatigueImpressionKey(campaignId: string, placementKey: string): string {
    return `ads:fatigue:i:${campaignId}:${placementKey}`;
}

function creativeFatigueClickKey(campaignId: string, placementKey: string): string {
    return `ads:fatigue:c:${campaignId}:${placementKey}`;
}

function placementMemoryImpressionKey(campaignId: string, placementKey: string): string {
    return `ads:placement:i:${campaignId}:${placementKey}`;
}

function placementMemoryClickKey(campaignId: string, placementKey: string): string {
    return `ads:placement:c:${campaignId}:${placementKey}`;
}

function creativeVariantImpressionKey(
    campaignId: string,
    placementKey: string,
    variantSignature: string
): string {
    return `ads:variant:i:${campaignId}:${placementKey}:${variantSignature}`;
}

function creativeVariantClickKey(
    campaignId: string,
    placementKey: string,
    variantSignature: string
): string {
    return `ads:variant:c:${campaignId}:${placementKey}:${variantSignature}`;
}

function placementBidLandscapeKey(placementKey: string): string {
    return `ads:bidland:${placementKey}`;
}

async function updateCampaignPlacementLearning(
    campaignId: string,
    placementKey: string,
    variantSignature: string,
    eventType: 'impression' | 'click'
): Promise<void> {
    if (redis.status !== 'ready') {
        return;
    }

    const pipeline = redis.pipeline();
    pipeline.incr(creativeFatigueImpressionKey(campaignId, placementKey));
    pipeline.expire(
        creativeFatigueImpressionKey(campaignId, placementKey),
        AD_CREATIVE_FATIGUE_WINDOW_SECONDS
    );
    pipeline.incr(placementMemoryImpressionKey(campaignId, placementKey));
    pipeline.expire(
        placementMemoryImpressionKey(campaignId, placementKey),
        AD_PLACEMENT_MEMORY_WINDOW_SECONDS
    );
    pipeline.incr(creativeVariantImpressionKey(campaignId, placementKey, variantSignature));
    pipeline.expire(
        creativeVariantImpressionKey(campaignId, placementKey, variantSignature),
        AD_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS
    );
    if (eventType === 'click') {
        pipeline.incr(creativeFatigueClickKey(campaignId, placementKey));
        pipeline.expire(
            creativeFatigueClickKey(campaignId, placementKey),
            AD_CREATIVE_FATIGUE_WINDOW_SECONDS
        );
        pipeline.incr(placementMemoryClickKey(campaignId, placementKey));
        pipeline.expire(
            placementMemoryClickKey(campaignId, placementKey),
            AD_PLACEMENT_MEMORY_WINDOW_SECONDS
        );
        pipeline.incr(creativeVariantClickKey(campaignId, placementKey, variantSignature));
        pipeline.expire(
            creativeVariantClickKey(campaignId, placementKey, variantSignature),
            AD_CREATIVE_VARIANT_MEMORY_WINDOW_SECONDS
        );
    }

    try {
        await pipeline.exec();
    } catch {
        // Ignore auxiliary learning failures in request path.
    }
}

async function readCampaignPlacementPerformanceSignals(
    campaigns: CachedCampaign[],
    placementKey: string
): Promise<Record<string, CampaignPlacementPerformance>> {
    if (campaigns.length === 0 || redis.status !== 'ready') {
        return {};
    }

    const uniqueCampaigns = Array.from(
        new Map(
            campaigns
                .map((campaign) => [String(campaign.id || '').trim(), campaign] as const)
                .filter(([campaignId]) => Boolean(campaignId))
        ).values()
    );
    if (uniqueCampaigns.length === 0) {
        return {};
    }

    const keys: string[] = [];
    for (const campaign of uniqueCampaigns) {
        const campaignId = String(campaign.id || '').trim();
        const variantSignature = campaignCreativeVariantSignature(campaign);
        keys.push(
            creativeFatigueImpressionKey(campaignId, placementKey),
            creativeFatigueClickKey(campaignId, placementKey),
            placementMemoryImpressionKey(campaignId, placementKey),
            placementMemoryClickKey(campaignId, placementKey),
            creativeVariantImpressionKey(campaignId, placementKey, variantSignature),
            creativeVariantClickKey(campaignId, placementKey, variantSignature)
        );
    }

    try {
        const values = await redis.mget(...keys);
        const result: Record<string, CampaignPlacementPerformance> = {};
        const readCount = (value: string | null) => {
            const parsed = Number(value || 0);
            return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
        };
        uniqueCampaigns.forEach((campaign, index) => {
            const campaignId = String(campaign.id || '').trim();
            const baseIndex = index * 6;
            result[campaignId] = {
                fatigueImpressions: readCount(values[baseIndex]),
                fatigueClicks: readCount(values[baseIndex + 1]),
                placementImpressions: readCount(values[baseIndex + 2]),
                placementClicks: readCount(values[baseIndex + 3]),
                variantImpressions: readCount(values[baseIndex + 4]),
                variantClicks: readCount(values[baseIndex + 5]),
            };
        });
        return result;
    } catch {
        return {};
    }
}

async function readPlacementBidLandscape(placementKey: string): Promise<PlacementBidLandscape | null> {
    if (redis.status !== 'ready') {
        return null;
    }
    try {
        const raw = await redis.get(placementBidLandscapeKey(placementKey));
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(String(raw || '{}')) as Partial<PlacementBidLandscape>;
        const averageWinningBid = Number(parsed.averageWinningBid || 0);
        const averagePoolBid = Number(parsed.averagePoolBid || 0);
        const maxSeenBid = Number(parsed.maxSeenBid || 0);
        const sampleCount = Number(parsed.sampleCount || 0);
        return {
            averageWinningBid: Number.isFinite(averageWinningBid) ? Math.max(0, averageWinningBid) : 0,
            averagePoolBid: Number.isFinite(averagePoolBid) ? Math.max(0, averagePoolBid) : 0,
            maxSeenBid: Number.isFinite(maxSeenBid) ? Math.max(0, maxSeenBid) : 0,
            sampleCount: Number.isFinite(sampleCount) ? Math.max(0, sampleCount) : 0,
            updatedAt:
                typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim().length > 0
                    ? parsed.updatedAt
                    : new Date().toISOString(),
        };
    } catch {
        return null;
    }
}

async function updatePlacementBidLandscape(
    placementKey: string,
    winnerBidAmount: number,
    poolAverageBidAmount: number,
    poolMaxBidAmount: number
): Promise<void> {
    if (redis.status !== 'ready') {
        return;
    }

    const current = await readPlacementBidLandscape(placementKey);
    const alpha = AD_BID_LANDSCAPE_EMA_ALPHA;
    const next: PlacementBidLandscape = {
        averageWinningBid:
            current && current.sampleCount > 0
                ? current.averageWinningBid * (1 - alpha) + winnerBidAmount * alpha
                : winnerBidAmount,
        averagePoolBid:
            current && current.sampleCount > 0
                ? current.averagePoolBid * (1 - alpha) + poolAverageBidAmount * alpha
                : poolAverageBidAmount,
        maxSeenBid:
            current ? Math.max(current.maxSeenBid, poolMaxBidAmount, winnerBidAmount) : Math.max(poolMaxBidAmount, winnerBidAmount),
        sampleCount: Math.min((current?.sampleCount || 0) + 1, 500000),
        updatedAt: new Date().toISOString(),
    };

    try {
        await redis.set(
            placementBidLandscapeKey(placementKey),
            JSON.stringify(next),
            'EX',
            AD_BID_LANDSCAPE_MEMORY_WINDOW_SECONDS
        );
    } catch {
        // Ignore bid landscape memory failures in request path.
    }
}

function creativeFatigueMultiplier(
    signal: CampaignPlacementPerformance | undefined,
    predictedCtrProbability: number
): number {
    const impressions = Math.max(0, Number(signal?.fatigueImpressions || 0));
    const clicks = Math.max(0, Number(signal?.fatigueClicks || 0));
    if (impressions < 10) {
        return 1;
    }

    const posteriorCtr = (clicks + 1.4) / Math.max(impressions + 44, 1);
    const expectedCtr = clampScore(predictedCtrProbability, 0.001, 0.08);
    const underperformance = clampScore((expectedCtr - posteriorCtr) / expectedCtr, 0, 1.2);
    const exposureLoad = clampScore(Math.log1p(impressions) / Math.log1p(260), 0, 1.3);
    const clickRecovery = clampScore(Math.log1p(clicks) / Math.log1p(18), 0, 1) * 0.08;
    return clampScore(1 - exposureLoad * 0.24 * underperformance + clickRecovery, 0.72, 1.05);
}

function placementWinRateMemoryMultiplier(
    signal: CampaignPlacementPerformance | undefined,
    predictedCtrProbability: number
): number {
    const impressions = Math.max(0, Number(signal?.placementImpressions || 0));
    const clicks = Math.max(0, Number(signal?.placementClicks || 0));
    if (impressions < 8) {
        return 1;
    }

    const posteriorCtr = (clicks + 1.8) / Math.max(impressions + 60, 1);
    const expectedCtr = clampScore(predictedCtrProbability, 0.001, 0.08);
    const ratio = clampScore(posteriorCtr / Math.max(expectedCtr, 0.001), 0.55, 1.6);
    const confidence = clampScore(Math.log1p(impressions) / Math.log1p(220), 0, 1);
    return clampScore(1 + (ratio - 1) * 0.34 * confidence, 0.86, 1.22);
}

function creativeVariantTestingMultiplier(
    signal: CampaignPlacementPerformance | undefined,
    predictedCtrProbability: number
): number {
    const impressions = Math.max(0, Number(signal?.variantImpressions || 0));
    const clicks = Math.max(0, Number(signal?.variantClicks || 0));
    if (impressions === 0) {
        return 1.07;
    }

    const posteriorCtr = (clicks + 1.2) / Math.max(impressions + 48, 1);
    const expectedCtr = clampScore(predictedCtrProbability, 0.001, 0.08);
    const ratio = clampScore(posteriorCtr / Math.max(expectedCtr, 0.001), 0.6, 1.65);
    const confidence = clampScore(Math.log1p(impressions) / Math.log1p(180), 0, 1);
    const explorationBoost = impressions < 20 ? (1 - impressions / 20) * 0.11 : 0;
    const quietPenalty = impressions > 28 && clicks === 0 ? 0.08 : 0;
    return clampScore(
        1 + (ratio - 1) * 0.24 * confidence + explorationBoost - quietPenalty,
        0.84,
        1.22
    );
}

function normalizedCampaignBidValue(
    campaign: Pick<CachedCampaign, 'bid_amount' | 'billing_model'>
): number {
    const rawBid = Math.max(Number(campaign.bid_amount || 0), 0.01);
    return normalizeBillingModel(campaign.billing_model) === CampaignBillingModel.CPC
        ? rawBid * CPC_CLICK_PRICE_MULTIPLIER
        : rawBid;
}

function bidPressureMemoryMultiplier(
    campaign: CachedCampaign,
    landscape: PlacementBidLandscape | null,
    predictedCtrProbability: number
): number {
    if (!landscape || landscape.sampleCount < 6) {
        return 1;
    }

    const bidValue = normalizedCampaignBidValue(campaign);
    const averageWinningBid = Math.max(landscape.averageWinningBid, 0.01);
    const averagePoolBid = Math.max(landscape.averagePoolBid, averageWinningBid * 0.72, 0.01);
    const competitiveness = clampScore(bidValue / averageWinningBid, 0.45, 1.8);
    const poolRatio = clampScore(bidValue / averagePoolBid, 0.45, 1.9);
    const sampleConfidence = clampScore(
        Math.log1p(landscape.sampleCount) / Math.log1p(120),
        0,
        1
    );
    const ctrShield =
        clampScore(Math.sqrt(clampScore(predictedCtrProbability, 0.0005, 0.08) * 220), 0, 1) *
        0.08;
    let multiplier = 1;
    if (competitiveness >= 1) {
        multiplier += Math.min((competitiveness - 1) * 0.18, 0.14);
    } else {
        multiplier -= Math.min((1 - competitiveness) * 0.2, 0.16);
    }

    multiplier += Math.min(Math.max(poolRatio - 1, 0) * 0.07, 0.08);
    if (landscape.maxSeenBid > 0 && bidValue < landscape.maxSeenBid * 0.34) {
        multiplier -= 0.04;
    }

    multiplier += ctrShield;
    return clampScore(1 + (multiplier - 1) * sampleConfidence, 0.82, 1.22);
}

function categoryRelevanceMultiplier(
    campaign: CachedCampaign,
    adUnitCategory: AdCategory,
    contextInterests: string[]
): number {
    const category = String(campaign.category || 'GENERAL').toUpperCase();
    const normalizedAdUnitCategory = String(adUnitCategory).toUpperCase();
    let multiplier = 0.85;
    if (category === normalizedAdUnitCategory) {
        multiplier += 0.55;
    } else if (category === 'GENERAL' || normalizedAdUnitCategory === 'GENERAL') {
        multiplier += 0.18;
    }

    if (contextInterests.includes(category)) {
        multiplier += 0.22;
    }

    return clampScore(multiplier, 0.65, 1.85);
}

function contextualIntentMultiplier(params: {
    campaign: CachedCampaign;
    contextInterests: string[];
    searchTerms: string[];
    behaviorVector: Record<string, number>;
    historyStrength: number;
}): number {
    const category = String(params.campaign.category || 'GENERAL').toUpperCase();
    if (category === 'GENERAL') {
        return 1;
    }

    const keywords = CATEGORY_KEYWORDS[category] || [];
    const joinedSearch = params.searchTerms.join(' ');
    const searchHit = keywords.some((keyword) => joinedSearch.includes(keyword)) ? 1 : 0;
    const explicitInterest = params.contextInterests.includes(category) ? 1 : 0;
    const profileScore = clampScore(Number(params.behaviorVector[category] || 0), 0, 1);
    const maxSignal = Math.max(searchHit * 0.82, explicitInterest * 0.65, profileScore);
    const intentWeight = 0.22 + clampScore(params.historyStrength, 0, 1) * 0.36;
    const multiplier = 1 + maxSignal * intentWeight;
    return clampScore(multiplier, 0.85, 1.78);
}

function creativeQualityMultiplier(
    campaign: CachedCampaign,
    predictedCtrProbability: number,
    trustScore: number
): number {
    const expectedCtrProbability = normalizeExpectedCtrProbability(campaign.expected_ctr);
    const expectedCtrLift = Math.min(expectedCtrProbability * 180, 0.45);
    const predictedCtrLift = Math.min(predictedCtrProbability * 260, 0.7);
    const trustLift = clampScore(trustScore / 100, 0.2, 1.25);
    const quality = 0.65 + expectedCtrLift + predictedCtrLift + trustLift * 0.4;
    return clampScore(quality, 0.6, 2.25);
}

function commercialStrengthMultiplier(
    campaign: CachedCampaign,
    predictedCtrProbability: number
): number {
    const rawBid = normalizedCampaignBidValue(campaign);
    const normalizedExpectedCtr = normalizeExpectedCtrProbability(campaign.expected_ctr);
    const ctrSignal = Math.max(predictedCtrProbability, normalizedExpectedCtr, 0.0005);
    const bidLift = clampScore(0.88 + Math.log10(rawBid + 1) * 0.26, 0.88, 1.34);
    const ctrLift = clampScore(0.9 + Math.sqrt(ctrSignal * 180), 0.9, 1.42);
    const blended = bidLift * 0.58 + ctrLift * 0.42;
    return clampScore(blended, 0.88, 1.38);
}

function industryAuctionScore(params: {
    campaign: CachedCampaign;
    adUnitCategory: AdCategory;
    contextInterests: string[];
    searchTerms: string[];
    behaviorVector: Record<string, number>;
    historyStrength: number;
    modelScore: number;
    predictedCtrProbability: number;
    trustScore: number;
}): number {
    const bidCpm = normalizedCampaignBidValue(params.campaign);
    const relevance = categoryRelevanceMultiplier(
        params.campaign,
        params.adUnitCategory,
        params.contextInterests
    );
    const pacing = budgetPacingMultiplier(params.campaign);
    const quality = creativeQualityMultiplier(
        params.campaign,
        params.predictedCtrProbability,
        params.trustScore
    );
    const commercialStrength = commercialStrengthMultiplier(
        params.campaign,
        params.predictedCtrProbability
    );
    // Stronger model lift signal for more aggressive optimization
    const modelLift = clampScore(0.78 + params.modelScore / 1200, 0.70, 1.65);
    const intentLift = contextualIntentMultiplier({
        campaign: params.campaign,
        contextInterests: params.contextInterests,
        searchTerms: params.searchTerms,
        behaviorVector: params.behaviorVector,
        historyStrength: params.historyStrength,
    });
    const textCreativeLift = textCreativeRankingMultiplier({
        campaign: params.campaign,
        searchTerms: params.searchTerms,
        contextInterests: params.contextInterests,
        historyStrength: params.historyStrength,
    });

    // ── Google Ads-Grade eCPM Value Calculation ──────────────────────
    const valuePerThousand = bidCpm * params.predictedCtrProbability * 1000;

    // ── Trust-Weighted Quality Factor ───────────────────────────────
    const trustFactor = clampScore(
        0.85 + (params.trustScore / 100) * 0.35,
        0.82, 1.25
    );

    return clampScore(
        valuePerThousand *
            relevance *
            pacing *
            quality *
            commercialStrength *
            modelLift *
            intentLift *
            textCreativeLift *
            trustFactor,
        0.0001,
        1_000_000
    );
}

function matchesCreativePreference(
    preference: AdUnitCreativePreference,
    creativeMode: ReturnType<typeof detectCreativeMode>
): boolean {
    if (preference === 'BOTH') {
        return true;
    }

    if (preference === 'IMAGE_ONLY') {
        return creativeMode === CREATIVE_MODE_IMAGE_ONLY;
    }

    return creativeMode === CREATIVE_MODE_IMAGE_WITH_LINK;
}

function isAdUnitWithinSchedule(adUnit: ResolvedAdUnit, now: Date): boolean {
    if (adUnit.delivery_mode !== 'SCHEDULED') {
        return true;
    }

    if (adUnit.active_from && adUnit.active_from > now) {
        return false;
    }

    if (adUnit.active_until && adUnit.active_until < now) {
        return false;
    }

    return true;
}

function hasCampaignBudget(campaign: CachedCampaign): boolean {
    const remaining = Number(campaign.budget || 0) - Number(campaign.spent || 0);
    return remaining + 1e-9 >= minimumBudgetToServe(campaign);
}

function isCampaignWithinSchedule(campaign: CachedCampaign, now: Date): boolean {
    if (!isWithinDeliverySchedule(campaign.delivery_schedule, now)) return false;
    const startDate = campaign.start_date ? new Date(campaign.start_date) : null;
    const endDate = campaign.end_date ? new Date(campaign.end_date) : null;

    if (startDate && startDate > now) {
        return false;
    }

    if (endDate && endDate < now) {
        return false;
    }

    return true;
}

function normalizeCampaignFormatKey(value: unknown): 'DISPLAY' | 'IN_FEED' | 'MULTIPLEX' | null {
    const normalized = String(value || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (normalized === 'IN_ARTICLE') {
        return 'IN_FEED';
    }
    if (
        normalized === 'DISPLAY' ||
        normalized === 'IN_FEED' ||
        normalized === 'MULTIPLEX'
    ) {
        return normalized;
    }
    return null;
}

function campaignCreativePayloadRecord(campaign: CachedCampaign): Record<string, unknown> {
    const payload = campaign.creative_payload;
    return payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
}

function buildCreativePayloadForServeResponse(
    payload: Record<string, unknown>
): Record<string, unknown> {
    const response: Record<string, unknown> = {};
    const assignString = (key: string) => {
        if (typeof payload[key] === 'string') {
            const value = String(payload[key] || '').trim();
            if (value) {
                response[key] = value;
            }
        }
    };
    const assignEnum = (key: string, allowed: string[]) => {
        if (typeof payload[key] !== 'string') {
            return;
        }
        const value = String(payload[key] || '')
            .trim()
            .toUpperCase();
        if (allowed.includes(value)) {
            response[key] = value;
        }
    };
    const assignInteger = (key: string, min: number, max: number) => {
        const parsed = Number.parseInt(String(payload[key] ?? ''), 10);
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            response[key] = parsed;
        }
    };
    const assignBoolean = (key: string) => {
        if (typeof payload[key] === 'boolean') {
            response[key] = payload[key];
        }
    };

    assignEnum('ad_format', ['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']);
    assignEnum('primary_format', ['DISPLAY', 'IN_FEED', 'IN_ARTICLE', 'MULTIPLEX']);
    if (Array.isArray(payload.enabled_formats)) {
        const formats = payload.enabled_formats
            .map((value) => normalizeCampaignFormatKey(value))
            .filter(
                (
                    value
                ): value is NonNullable<ReturnType<typeof normalizeCampaignFormatKey>> =>
                    value !== null
            );
        if (formats.length > 0) {
            response.enabled_formats = Array.from(new Set(formats));
        }
    }
    assignEnum('builder_mode', ['RECOMMENDED', 'MANUAL']);
    assignEnum('asset_mode', ['MEDIA', 'TEXT_ONLY']);
    assignString('layout');
    assignString('card_style');
    assignString('brand_name');
    assignString('sponsor_label');
    assignBoolean('render_text');
    assignString('headline');
    assignString('secondary_title');
    assignString('description');
    assignString('cta_label');
    assignString('preview_theme');
    assignString('recommended_placement');
    assignString('placement_hint');
    assignString('format_notes');
    assignInteger('custom_width', 120, 1920);
    assignInteger('custom_height', 90, 1600);
    assignEnum('text_position', ['AUTO', 'BELOW', 'SIDE', 'OVERLAY']);
    assignEnum('content_width', ['AUTO', 'FIT', 'ARTICLE', 'FULL']);
    assignEnum('content_balance', ['AUTO', 'BALANCED', 'IMAGE_LARGE', 'TEXT_LARGE']);
    assignEnum('media_fit', ['COVER', 'CONTAIN']);
    assignEnum('creative_mode', ['IMAGE_ONLY', 'IMAGE_WITH_LINK']);
    assignBoolean('multi_placement_mode');

    return response;
}

function enabledCampaignFormats(campaign: CachedCampaign): string[] {
    const payload = campaignCreativePayloadRecord(campaign);
    const fromList = Array.isArray(payload.enabled_formats)
        ? payload.enabled_formats
              .map((value) => normalizeCampaignFormatKey(value))
              .filter(
                  (
                      value
                  ): value is NonNullable<ReturnType<typeof normalizeCampaignFormatKey>> =>
                      value !== null
              )
        : [];
    if (fromList.length > 0) {
        return Array.from(new Set(fromList));
    }
    const primary =
        normalizeCampaignFormatKey(payload.primary_format) ||
        normalizeCampaignFormatKey(payload.ad_format);
    return primary ? [primary] : [];
}

function deriveAdUnitFormatKey(adUnit: { placement: string | null }): string | null {
    const placement = String(adUnit.placement || '').trim();
    if (!placement) {
        return null;
    }
    if (placement.toLowerCase().startsWith('custom::')) {
        const parts = placement.split('::');
        return normalizeCampaignFormatKey(parts[1]);
    }
    const normalized = placement.toUpperCase();
    if (normalized.includes('MULTIPLEX') || normalized.includes('GRID_WALL')) {
        return 'MULTIPLEX';
    }
    if (normalized.includes('IN_FEED') || normalized.includes('FEED') || normalized.includes('SCROLL_INLINE')) {
        return 'IN_FEED';
    }
    if (
        normalized.includes('DISPLAY') ||
        normalized.includes('FIXED_TOP') ||
        normalized.includes('FIXED_BOTTOM') ||
        normalized.includes('STICKY') ||
        normalized.includes('SIDEBAR')
    ) {
        return 'DISPLAY';
    }
    return null;
}

function deriveRequestedFormatKey(
    slot: string | undefined,
    adUnit: { placement: string | null }
): 'DISPLAY' | 'IN_FEED' | 'MULTIPLEX' | null {
    const raw = String(slot || adUnit.placement || '').trim().toUpperCase();
    if (!raw) {
        return deriveAdUnitFormatKey(adUnit) as 'DISPLAY' | 'IN_FEED' | 'MULTIPLEX' | null;
    }
    if (raw.includes('MULTIPLEX') || raw.includes('GRID_WALL') || raw.includes('DISCOVERY')) {
        return 'MULTIPLEX';
    }
    if (raw.includes('IN_FEED') || raw.includes('FEED') || raw.includes('SCROLL') || raw.includes('ARTICLE_INLINE') || raw.includes('STORY')) {
        return 'IN_FEED';
    }
    if (raw.includes('DISPLAY') || raw.includes('FIXED_TOP') || raw.includes('HOMEPAGE_TOP') || raw.includes('TOP') || raw.includes('STICKY') || raw.includes('SIDEBAR')) {
        return 'DISPLAY';
    }
    return deriveAdUnitFormatKey(adUnit) as 'DISPLAY' | 'IN_FEED' | 'MULTIPLEX' | null;
}

function placementPriorityMultiplier(
    campaign: CachedCampaign,
    adUnit: ResolvedAdUnit,
    slot: string | undefined
): number {
    const requestedFormat = deriveRequestedFormatKey(slot, adUnit);
    const campaignFormats = enabledCampaignFormats(campaign);
    const placementHint = String(
        (campaign.creative_payload as Record<string, unknown> | null)?.recommended_placement ||
        (campaign.creative_payload as Record<string, unknown> | null)?.placement_hint ||
        ''
    )
        .trim()
        .toUpperCase();

    if (!requestedFormat) {
        return 1;
    }

    if (requestedFormat === 'DISPLAY') {
        if (campaignFormats.includes('DISPLAY')) {
            return placementHint.includes('FIXED_TOP') || placementHint.includes('TOP') ? 1.45 : 1.25;
        }
        if (campaignFormats.includes('IN_FEED') || campaignFormats.includes('MULTIPLEX')) {
            return 0.72;
        }
        return 1;
    }

    if (requestedFormat === 'IN_FEED') {
        if (campaignFormats.includes('IN_FEED')) {
            return 1.32;
        }
        if (campaignFormats.includes('DISPLAY')) {
            return 0.78;
        }
        return 0.92;
    }

    if (requestedFormat === 'MULTIPLEX') {
        if (campaignFormats.includes('MULTIPLEX')) {
            return 1.36;
        }
        if (campaignFormats.includes('DISPLAY')) {
            return 0.68;
        }
        return 0.9;
    }

    return 1;
}

function isCampaignEnabledForAdUnit(campaign: CachedCampaign, adUnit: ResolvedAdUnit): boolean {
    const enabledFormats = enabledCampaignFormats(campaign);
    const adUnitFormat = deriveAdUnitFormatKey(adUnit);
    if (enabledFormats.length === 0 || !adUnitFormat) {
        return true;
    }
    return enabledFormats.includes(adUnitFormat);
}

async function filterCampaignsByDailyCap(
    campaigns: CachedCampaign[],
    now: Date
): Promise<CachedCampaign[]> {
    const limited = campaigns.filter(
        (campaign) =>
            Number.isFinite(campaign.daily_impression_cap) &&
            Number(campaign.daily_impression_cap) > 0
    );

    if (limited.length === 0) {
        return campaigns;
    }

    const startOfDayUtc = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
    );
    const grouped = await prisma.impression.groupBy({
        by: ['campaign_id'],
        where: {
            campaign_id: { in: limited.map((campaign) => campaign.id) },
            created_at: { gte: startOfDayUtc },
        },
        _count: { _all: true },
    });

    const servedToday = new Map<string, number>(
        grouped.map((row) => [row.campaign_id, row._count._all])
    );

    return campaigns.filter((campaign) => {
        const cap = campaign.daily_impression_cap;
        if (!cap || cap <= 0) {
            return true;
        }

        return (servedToday.get(campaign.id) || 0) < cap;
    });
}

async function filterCampaignsByVisitorCap(
    campaigns: CachedCampaign[],
    adUnitId: string,
    visitorId: string | null
): Promise<CachedCampaign[]> {
    if (AD_VISITOR_CAMPAIGN_CAP_PER_WINDOW <= 0) {
        return campaigns;
    }

    const safeVisitorId = normalizeVisitorId(visitorId || undefined);
    if (!safeVisitorId || campaigns.length === 0) {
        return campaigns;
    }

    try {
        const keys = campaigns.map((campaign) =>
            visitorCampaignCapKey(campaign.id, adUnitId, safeVisitorId)
        );
        const counts = await redis.mget(...keys);
        return campaigns.filter((campaign, index) => {
            const served = Number.parseInt(String(counts[index] || '0'), 10);
            const safeServed = Number.isFinite(served) ? served : 0;
            return safeServed < AD_VISITOR_CAMPAIGN_CAP_PER_WINDOW;
        });
    } catch {
        return campaigns;
    }
}

async function filterCampaignsByNetworkUserCap(
    campaigns: CachedCampaign[],
    networkUserKey: string | null
): Promise<CachedCampaign[]> {
    if (AD_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW <= 0) {
        return campaigns;
    }

    const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey || undefined);
    if (!safeNetworkUserKey || campaigns.length === 0) {
        return campaigns;
    }

    try {
        const keys = campaigns.map((campaign) =>
            networkUserCampaignCapKey(campaign.id, safeNetworkUserKey)
        );
        const counts = await redis.mget(...keys);
        return campaigns.filter((campaign, index) => {
            const served = Number.parseInt(String(counts[index] || '0'), 10);
            const safeServed = Number.isFinite(served) ? served : 0;
            return safeServed < AD_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW;
        });
    } catch {
        return campaigns;
    }
}

async function markNetworkUserCampaignImpression(
    campaignId: string,
    networkUserKey: string | null
): Promise<void> {
    if (AD_NETWORK_USER_CAMPAIGN_CAP_PER_WINDOW <= 0) {
        return;
    }

    const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey || undefined);
    if (!safeNetworkUserKey || !campaignId) {
        return;
    }
    try {
        const key = networkUserCampaignCapKey(campaignId, safeNetworkUserKey);
        await consumeSharedWindow(key, AD_NETWORK_USER_CAP_WINDOW_SECONDS);
    } catch {
        // Ignore network-user cap cache failures.
    }
}

function sampleBySoftmax(
    candidates: DecisionCandidate[],
    temperatureOverride?: number
): DecisionCandidate {
    if (candidates.length === 1) {
        return candidates[0];
    }

    const maxScore = Math.max(...candidates.map((item) => item.combinedScore));
    const temperature = clampScore(
        Number.isFinite(temperatureOverride) ? Number(temperatureOverride) : AD_SOFTMAX_TEMPERATURE,
        0.05,
        5
    );
    const weighted = candidates.map((item) => {
        const exponent = (item.combinedScore - maxScore) / temperature;
        return {
            candidate: item,
            weight: Math.exp(exponent),
        };
    });
    const total = weighted.reduce((sum, item) => sum + item.weight, 0);
    if (!Number.isFinite(total) || total <= 0) {
        return candidates[0];
    }

    let threshold = Math.random() * total;
    for (const item of weighted) {
        threshold -= item.weight;
        if (threshold <= 0) {
            return item.candidate;
        }
    }

    return weighted[weighted.length - 1].candidate;
}

function averageModelConfidence(candidates: DecisionCandidate[]): number {
    if (!candidates.length) {
        return 0;
    }

    const total = candidates.reduce((sum, item) => {
        return sum + clampScore(Number(item.confidence || 0), 0, 1);
    }, 0);
    return clampScore(total / candidates.length, 0, 1);
}

function gaussianRandom(): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function sampleBetaApprox(alpha: number, beta: number): number {
    const safeAlpha = Math.max(0.0001, alpha);
    const safeBeta = Math.max(0.0001, beta);
    const total = safeAlpha + safeBeta;
    const mean = safeAlpha / total;
    const variance = (safeAlpha * safeBeta) / (total * total * (total + 1));
    const std = Math.sqrt(Math.max(variance, 1e-8));
    const sampled = mean + gaussianRandom() * std;
    return clampScore(sampled, 0.0001, 0.9999);
}

function scoreWithBanditBonus(candidate: DecisionCandidate): number {
    const confidence = clampScore(Number(candidate.confidence || 0), 0, 1);
    const uncertainty = 1 - confidence;
    const explorationSignal =
        clampScore(Number(candidate.explorationBonus || 0), 0, 2.5) + uncertainty;
    return candidate.combinedScore * (1 + AD_UCB_SCORE_WEIGHT * explorationSignal);
}

function pickByThompsonSampling(pool: DecisionCandidate[]): DecisionCandidate {
    let best = pool[0];
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const candidate of pool) {
        const ctr = clampScore(Number(candidate.predictedCtr || 0.001), 0.0002, 0.5);
        const confidence = clampScore(Number(candidate.confidence || 0), 0, 1);
        // More aggressive posterior: higher pseudo-observations = sharper sampling
        const pseudoObservations = 10 + confidence * 120;
        const alpha = 1.2 + ctr * pseudoObservations;
        const beta = 1.2 + (1 - ctr) * pseudoObservations;
        const sampledCtr = sampleBetaApprox(alpha, beta);
        // Uncertainty bonus: under-explored candidates get extra exploration weight
        const uncertaintyBonus = (1 - confidence) * 0.15;
        const score = (sampledCtr + uncertaintyBonus) * scoreWithBanditBonus(candidate);
        if (score > bestScore) {
            best = candidate;
            bestScore = score;
        }
    }

    return best;
}

function pickCandidateWithStrategy(scored: DecisionCandidate[]): {
    selected: DecisionCandidate;
    mode: SelectionMode;
    pool: DecisionCandidate[];
} {
    const sorted = [...scored].sort((a, b) => scoreWithBanditBonus(b) - scoreWithBanditBonus(a));
    const pool = sorted.slice(0, AD_CANDIDATE_POOL_SIZE);
    if (pool.length === 0) {
        return { selected: sorted[0], mode: 'fallback_ranked', pool: sorted };
    }

    const avgConfidence = averageModelConfidence(pool);
    const dynamicExplorationRate = clampScore(
        AD_EXPLORATION_RATE + (1 - avgConfidence) * AD_DYNAMIC_EXPLORATION_BOOST,
        0.02,
        0.5
    );
    const dynamicTemperature = clampScore(
        AD_SOFTMAX_TEMPERATURE * (1 + (1 - avgConfidence) * 1.2),
        0.05,
        5
    );
    const exploreEligible = pool.length > 1;
    const shouldExplore = exploreEligible && Math.random() < dynamicExplorationRate;
    if (shouldExplore) {
        if (Math.random() < AD_THOMPSON_EXPLORE_SHARE) {
            return {
                selected: pickByThompsonSampling(pool),
                mode: 'explore_thompson',
                pool,
            };
        }

        const index = 1 + Math.floor(Math.random() * (pool.length - 1));
        return {
            selected: pool[index],
            mode: 'explore_random',
            pool,
        };
    }

    return {
        selected: sampleBySoftmax(pool, dynamicTemperature),
        mode: 'exploit_softmax',
        pool,
    };
}

function shuffleCandidates(scored: DecisionCandidate[]): DecisionCandidate[] {
    const items = [...scored];
    for (let i = items.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = items[i];
        items[i] = items[j];
        items[j] = tmp;
    }
    return items;
}

function ipHash(ip: string): string {
    return crypto.createHash('sha1').update(ip).digest('hex').slice(0, 12);
}

function normalizeVisitorId(visitorId?: string): string | null {
    const normalized = String(visitorId || '').trim();
    if (!/^[A-Za-z0-9_-]{12,96}$/.test(normalized)) {
        return null;
    }
    return normalized;
}

function visitorHash(visitorId: string): string {
    return crypto.createHash('sha1').update(visitorId).digest('hex').slice(0, 16);
}

function normalizeNetworkUserKey(networkUserKey?: string): string | null {
    const normalized = String(networkUserKey || '').trim();
    if (!/^[A-Za-z0-9_-]{12,160}$/.test(normalized)) {
        return null;
    }
    return normalized;
}

function networkUserHash(networkUserKey: string): string {
    return crypto.createHash('sha256').update(networkUserKey).digest('hex').slice(0, 24);
}

function networkUserCampaignCapKey(campaignId: string, networkUserKey: string): string {
    return `ads:nfreq:${campaignId}:${networkUserHash(networkUserKey)}`;
}

function networkUserProfileKey(networkUserKey: string): string {
    return `ads:nprofile:${networkUserHash(networkUserKey)}`;
}

async function readNetworkUserProfile(networkUserKey: string | null): Promise<NetworkUserProfile | null> {
    const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey || undefined);
    if (!safeNetworkUserKey) {
        return null;
    }

    try {
        const raw = await redis.get(networkUserProfileKey(safeNetworkUserKey));
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(String(raw || '{}')) as Partial<{
            vector: Record<string, unknown>;
            impressions: number;
            clicks: number;
            history_strength: number;
            updated_at: number;
        }>;
        const vector = normalizeBehaviorVector(parsed.vector || {});
        const impressions = Math.max(0, Number.parseInt(String(parsed.impressions || 0), 10));
        const clicks = Math.max(0, Number.parseInt(String(parsed.clicks || 0), 10));
        const historyStrength = clamp(Number(parsed.history_strength || 0), 0, 1);
        const updatedAt = Math.max(0, Number.parseInt(String(parsed.updated_at || 0), 10));
        return {
            vector,
            topInterests: topBehaviorInterests(vector),
            historyStrength,
            impressions,
            clicks,
            updatedAt,
        };
    } catch {
        return null;
    }
}

async function upsertNetworkUserProfile(
    networkUserKey: string | null,
    signal: {
        event: BillingEventType;
        interests: string[];
        campaignCategory?: AdCategory | string | null;
    }
): Promise<void> {
    const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey || undefined);
    if (!safeNetworkUserKey) {
        return;
    }

    const current = await readNetworkUserProfile(safeNetworkUserKey);
    const now = Date.now();
    const elapsedHours =
        current && current.updatedAt > 0 ? Math.max(0, (now - current.updatedAt) / 3_600_000) : 0;
    const decay = Math.pow(0.5, elapsedHours / 120);
    const vector: Record<string, number> = {};

    if (current) {
        for (const [category, score] of Object.entries(current.vector)) {
            const normalized = normalizeCategoryToken(category);
            if (!normalized) {
                continue;
            }
            const decayed = clamp(Number(score || 0) * decay, 0, 1);
            if (decayed > 0.02) {
                vector[normalized] = decayed;
            }
        }
    }

    const seedInterests = Array.from(
        new Set([
            ...(signal.interests || [])
                .map((value) => normalizeCategoryToken(String(value)))
                .filter((value): value is string => Boolean(value)),
            normalizeCategoryToken(String(signal.campaignCategory || '')) || '',
        ])
    ).filter(Boolean);

    const increment = signal.event === 'click' ? 0.22 : 0.08;
    for (const category of seedInterests) {
        vector[category] = clamp(Number(vector[category] || 0) + increment, 0, 1);
    }

    const impressions = (current?.impressions || 0) + (signal.event === 'impression' ? 1 : 0);
    const clicks = (current?.clicks || 0) + (signal.event === 'click' ? 1 : 0);
    const historyStrength = clamp(
        Number(
            (
                Math.min(0.65, Math.log10(Math.max(impressions, 1) + 1) / 2.1) +
                Math.min(0.35, Math.log10(Math.max(clicks, 1) + 1) / 3.2)
            ).toFixed(4)
        ),
        0,
        1
    );

    const payload = {
        vector,
        impressions,
        clicks,
        history_strength: historyStrength,
        updated_at: now,
    };

    try {
        await redis.set(
            networkUserProfileKey(safeNetworkUserKey),
            JSON.stringify(payload),
            'EX',
            AD_NETWORK_PROFILE_TTL_SECONDS
        );
    } catch {
        // Ignore profile cache failures.
    }
}

function visitorCampaignCapKey(campaignId: string, adUnitId: string, visitorId: string): string {
    return `ads:vfreq:${campaignId}:${adUnitId}:${visitorHash(visitorId)}`;
}

async function markVisitorCampaignImpression(
    campaignId: string,
    adUnitId: string,
    visitorId: string
): Promise<void> {
    if (AD_VISITOR_CAMPAIGN_CAP_PER_WINDOW <= 0) {
        return;
    }

    const safeVisitorId = normalizeVisitorId(visitorId);
    if (!safeVisitorId || !campaignId || !adUnitId) {
        return;
    }
    try {
        const key = visitorCampaignCapKey(campaignId, adUnitId, safeVisitorId);
        await consumeSharedWindow(key, AD_VISITOR_CAP_WINDOW_SECONDS);
    } catch {
        // Ignore visitor cap cache failures.
    }
}

async function consumeIpFrequencyPermit(campaignId: string, adUnitId: string, ip: string) {
    if (AD_IP_CAP_PER_WINDOW <= 0) {
        return true;
    }

    if (!ip) {
        return true;
    }

    const key = `ads:freq:${campaignId}:${adUnitId}:${ipHash(ip)}`;
    try {
        const { count } = await consumeSharedWindow(key, AD_IP_CAP_WINDOW_SECONDS);
        return count <= AD_IP_CAP_PER_WINDOW;
    } catch {
        return true;
    }
}

async function consumeClickPermit(campaignId: string, adUnitId: string | undefined, ip: string) {
    if (AD_CLICK_CAP_PER_WINDOW <= 0) {
        return true;
    }

    if (!ip) {
        return true;
    }

    const key = `ads:click:${campaignId}:${adUnitId || 'na'}:${ipHash(ip)}`;
    try {
        const { count } = await consumeSharedWindow(key, AD_CLICK_CAP_WINDOW_SECONDS);
        return count <= AD_CLICK_CAP_PER_WINDOW;
    } catch {
        return true;
    }
}

function recentCampaignKey(adUnitId: string, ip: string): string {
    return `ads:recent:${adUnitId}:${ipHash(ip)}`;
}

async function getRecentCampaignForAdUnit(adUnitId: string, ip: string): Promise<string | null> {
    if (AD_RECENT_CAMPAIGN_COOLDOWN_SECONDS <= 0) {
        return null;
    }

    if (!ip || !adUnitId) {
        return null;
    }

    try {
        const cached = await redis.get(recentCampaignKey(adUnitId, ip));
        const value = String(cached || '').trim();
        return value || null;
    } catch {
        return null;
    }
}

async function setRecentCampaignForAdUnit(adUnitId: string, ip: string, campaignId: string): Promise<void> {
    if (AD_RECENT_CAMPAIGN_COOLDOWN_SECONDS <= 0) {
        return;
    }

    if (!ip || !adUnitId || !campaignId) {
        return;
    }

    try {
        await redis.set(
            recentCampaignKey(adUnitId, ip),
            campaignId,
            'EX',
            AD_RECENT_CAMPAIGN_COOLDOWN_SECONDS
        );
    } catch {
        // Ignore cache write failures.
    }
}

function isSuspiciousUserAgent(userAgent?: string): boolean {
    const ua = String(userAgent || '').toLowerCase().trim();
    if (!ua) {
        return true;
    }

    const blockedFragments = [
        'bot',
        'crawler',
        'spider',
        'headless',
        'playwright',
        'selenium',
        'phantomjs',
        'curl',
        'wget',
        'python-requests',
        'scrapy',
        'httpclient',
    ];

    return blockedFragments.some((fragment) => ua.includes(fragment));
}

export async function serveAd(
    adUnitId: string | undefined,
    device: string,
    platform: string,
    siteCode: string | undefined,
    contextEncoded: string | undefined,
    country: string,
    ip: string,
    origin: string | undefined,
    referer: string | undefined,
    pageHost?: string,
    userAgent?: string,
    preferredSize?: string,
    slot?: string,
    visitorId?: string,
    networkUserKey?: string,
    requestId?: string,
    includeDecisionMeta?: boolean,
    excludedCampaignIds?: string[],
    rtbCpmOnly = false
) {
    const requestHost =
        readHostFromUrl(origin) || readHostFromUrl(referer) || readHostFromToken(pageHost);
    const requestedPlatform = normalizeInventoryPlatform(platform);
    const normalizedSize = normalizeAdSize(preferredSize);
    const adUnit = await resolveAdUnit(
        adUnitId,
        siteCode,
        requestedPlatform,
        requestHost,
        normalizedSize,
        slot
    );

    if (!adUnit) {
        logNoFill('ad_unit_not_resolved', {
            site_code: siteCode || null,
            request_host: requestHost,
            requested_platform: requestedPlatform,
            preferred_size: normalizedSize,
            slot: slot || null,
        });
        return null;
    }

    // Defense-in-depth: never serve ads to obvious automated traffic.
    if (isSuspiciousUserAgent(userAgent)) {
        return null;
    }

    const allCampaigns = await getActiveCampaignsForServe();
    const campaigns = rtbCpmOnly ? allCampaigns.filter((campaign) =>
        normalizeBillingModel(campaign.billing_model) === CampaignBillingModel.CPM &&
        campaign.ad_size === adUnit.size &&
        campaignCreativeMediaType(campaign.creative_payload) === 'IMAGE' &&
        Boolean(campaign.image_url) &&
        detectCreativeMode(campaign.target_url) !== CREATIVE_MODE_IMAGE_ONLY
    ) : allCampaigns;

    const now = new Date();
    const deviceType = normalizeDeviceTarget(device);
    const inventoryPlatform = normalizeInventoryPlatform(platform || adUnit.platform);
    const decodedContext = decodeContext(contextEncoded);
    const countryCode = resolveServeCountryCode(country, decodedContext);
    const normalizedNetworkUserKey = normalizeNetworkUserKey(networkUserKey);
    const networkProfile = await readNetworkUserProfile(normalizedNetworkUserKey);
    const normalizedVisitorId = normalizeVisitorId(visitorId);
    const personalizationEnabled = decodedContext.consent;
    const urlDerivedInterests = personalizationEnabled ? inferInterestsFromUrl(referer) : [];
    const urlSearchTerms = personalizationEnabled ? inferSearchTermsFromUrl(referer) : [];
    const mergedSearchTerms = personalizationEnabled
        ? Array.from(new Set([...urlSearchTerms, ...decodedContext.searchTerms])).slice(0, 8)
        : [];
    const mergedBehaviorVector = personalizationEnabled
        ? mergeBehaviorVectors(decodedContext.behaviorVector, networkProfile?.vector || {})
        : networkProfile?.vector || {};
    const mergedHistoryStrength = personalizationEnabled
        ? clamp(
              Math.max(decodedContext.historyStrength, Number(networkProfile?.historyStrength || 0)),
              0,
              1
          )
        : clamp(Number(networkProfile?.historyStrength || 0), 0, 1);
    const contextInterests = personalizationEnabled
        ? Array.from(
              new Set([
                  ...urlDerivedInterests,
                  ...decodedContext.interests,
                  ...inferInterestsFromSearchTerms(mergedSearchTerms),
                  ...topBehaviorInterests(mergedBehaviorVector),
                  ...(networkProfile?.topInterests || []),
              ])
          ).slice(0, 8)
        : [];

    if (adUnit.platform === 'WEB' && !requestHost) {
        logNoFill('missing_request_host', {
            ad_unit_id: adUnit.id,
            site_code: siteCode || null,
            platform: adUnit.platform,
        });
        return null;
    }

    if (campaigns.length === 0) {
        logNoFill('no_active_campaigns', {
            ad_unit_id: adUnit.id,
            request_host: requestHost,
            country: countryCode,
            platform: inventoryPlatform,
            device: deviceType,
        });
        return null;
    }

    const preliminary = campaigns.filter((campaign) => {
        const campaignPlatform = campaign.platform || 'WEB';

        if (!hasCampaignBudget(campaign)) {
            return false;
        }

        if (!isCampaignWithinSchedule(campaign, now)) {
            return false;
        }

        if (campaignPlatform !== inventoryPlatform || adUnit.platform !== inventoryPlatform) {
            return false;
        }

        if (!isCampaignEnabledForAdUnit(campaign, adUnit)) {
            return false;
        }

        if (campaign.device_target !== 'ALL' && campaign.device_target !== deviceType) {
            return false;
        }

        if (
            campaign.geo_target.length > 0 &&
            !campaign.geo_target.map((geo) => geo.toUpperCase()).includes(countryCode)
        ) {
            return false;
        }

        return true;
    });
    // Read restrictions from the authoritative store even when campaign data is cached.
    // A failed read aborts delivery, so cache invalidation failures cannot broaden targeting.
    const policies = new Map<string, { inventory_domain_policy: string | null; frequency_policy: string | null;
        daily_spend_limit: number | null; daily_spend_day: string | null; daily_spend_amount: number }>();
    for (let offset = 0; offset < preliminary.length; offset += 300) {
        const batches = Array.from({ length: Math.min(4, Math.ceil((preliminary.length - offset) / 75)) },
            (_, index) => preliminary.slice(offset + index * 75, offset + (index + 1) * 75).map(c => c.id));
        const results = await Promise.all(batches.map(ids => prisma.campaign.findMany({
            where: { id: { in: ids }, status: CampaignStatus.ACTIVE },
            select: { id: true, inventory_domain_policy: true, frequency_policy: true,
                daily_spend_limit: true, daily_spend_day: true, daily_spend_amount: true },
        })));
        for (const rows of results) for (const row of rows) policies.set(row.id, row);
    }
    const spendDay = utcSpendDay(now).key;
    const baseMatched = preliminary.filter(campaign => {
        const policy = policies.get(campaign.id);
        return policy && !(policy.daily_spend_limit !== null && policy.daily_spend_day === spendDay &&
            policy.daily_spend_amount >= policy.daily_spend_limit - 1e-9) &&
            matchesInventoryDomainPolicy(policy.inventory_domain_policy, adUnit.publisher.domain);
    });
    const strictMatched = baseMatched.filter((campaign) => {
        const creativeMode = detectCreativeMode(campaign.target_url);
        const campaignCategory = campaign.category || 'GENERAL';
        if (!matchesCreativePreference(adUnit.creative_preference, creativeMode)) {
            return false;
        }
        if (
            adUnit.category !== 'GENERAL' &&
            campaignCategory !== 'GENERAL' &&
            campaignCategory !== adUnit.category
        ) {
            return false;
        }
        return true;
    });
    const relaxedCategoryMatched = baseMatched.filter((campaign) => {
        const creativeMode = detectCreativeMode(campaign.target_url);
        return matchesCreativePreference(adUnit.creative_preference, creativeMode);
    });
    const matched =
        strictMatched.length > 0
            ? strictMatched
            : relaxedCategoryMatched.length > 0
              ? relaxedCategoryMatched
              : baseMatched;

    const capped = await filterCampaignsByDailyCap(matched, now);
    const sizeMatched = capped.filter((campaign) => campaign.ad_size === adUnit.size);
    const available = sizeMatched.length > 0 ? sizeMatched : capped;
    const excludedSet = new Set(
        (excludedCampaignIds || [])
            .map((value) => String(value || '').trim())
            .filter((value) => value.length > 0)
    );
    const eligibleCampaigns =
        excludedSet.size > 0
            ? available.filter((campaign) => !excludedSet.has(campaign.id))
            : available;

    if (eligibleCampaigns.length === 0) {
        logNoFill('no_eligible_campaigns_after_filters', {
            ad_unit_id: adUnit.id,
            request_host: requestHost,
            country: countryCode,
            platform: inventoryPlatform,
            device: deviceType,
            locale: decodedContext.locale,
            timezone: decodedContext.timezone,
            active_campaigns: campaigns.length,
            base_matched: baseMatched.length,
            matched: matched.length,
            capped: capped.length,
            available: available.length,
            excluded_ids: excludedSet.size,
        });
        return null;
    }

    const visitorCappedCampaigns = await filterCampaignsByVisitorCap(
        eligibleCampaigns,
        adUnit.id,
        normalizedVisitorId
    );
    const frequencySafeCampaigns = normalizedVisitorId ? visitorCappedCampaigns : eligibleCampaigns;
    const networkCappedCampaigns = await filterCampaignsByNetworkUserCap(
        frequencySafeCampaigns,
        normalizedNetworkUserKey
    );
    const deliverySafeCampaigns = normalizedNetworkUserKey
        ? networkCappedCampaigns
        : frequencySafeCampaigns;

    if (deliverySafeCampaigns.length === 0) {
        logNoFill('frequency_or_profile_cap_exhausted', {
            ad_unit_id: adUnit.id,
            request_host: requestHost,
            country: countryCode,
            eligible_campaigns: eligibleCampaigns.length,
            visitor_safe_campaigns: frequencySafeCampaigns.length,
            network_safe_campaigns: networkCappedCampaigns.length,
            has_visitor_id: Boolean(normalizedVisitorId),
            has_network_user_key: Boolean(normalizedNetworkUserKey),
        });
        return null;
    }

    let scoredCandidates: DecisionCandidate[];
    let shadowScoredCandidates: DecisionCandidate[];
    let strategicPick:
        | {
              selected: DecisionCandidate;
              mode: SelectionMode;
              pool: DecisionCandidate[];
          }
        | null = null;
    const placementKey = optimizerPlacementKey(slot, adUnit);

    const buildRankedCandidates = async (
        campaignList: CachedCampaign[],
        personalized: boolean,
        scoreOptions?: Parameters<typeof scoreCampaignBatch>[1]
    ): Promise<DecisionCandidate[]> => {
        const [realtimeScores, placementSignals, bidLandscape] = await Promise.all([
            scoreCampaignBatch(
                campaignList.map((campaign) => ({
                    campaignId: campaign.id,
                    campaignCategory: campaign.category,
                    adUnitCategory: adUnit.category,
                    interests: personalized ? contextInterests : [],
                    deviceTarget: deviceType,
                    platform: inventoryPlatform,
                    creativeMode: detectCreativeMode(campaign.target_url),
                    bidAmount: campaign.bid_amount,
                })),
                scoreOptions
            ),
            readCampaignPlacementPerformanceSignals(campaignList, placementKey),
            readPlacementBidLandscape(placementKey),
        ]);

        return campaignList
            .map((campaign) => {
                const model = realtimeScores[campaign.id];
                const modelScore = model?.score || 0;
                const ruleScore = personalized
                    ? campaignScore(campaign, adUnit.category, contextInterests)
                    : 0;
                const predictedCtr = Number.isFinite(model?.predicted_ctr)
                    ? clampScore(
                          Number(model?.predicted_ctr || 0),
                          0.0004,
                          personalized ? 0.24 : 0.2
                      )
                    : normalizeExpectedCtrProbability(campaign.expected_ctr);
                const trustScore = Number.isFinite(model?.trust_score)
                    ? clampScore(Number(model?.trust_score || 0), 1, 100)
                    : personalized
                      ? 40
                      : 38;
                const confidence = Number.isFinite(model?.confidence)
                    ? clampScore(Number(model?.confidence || 0), 0, 1)
                    : personalized
                      ? 0.2
                      : 0.18;
                const explorationBonus = Number.isFinite(model?.exploration_bonus)
                    ? clampScore(Number(model?.exploration_bonus || 0), 0, 3)
                    : null;
                const sampleSize = Number.isFinite(model?.sample_size)
                    ? Math.max(Number(model?.sample_size || 0), 0)
                    : null;
                const auctionScore = industryAuctionScore({
                    campaign,
                    adUnitCategory: adUnit.category,
                    contextInterests: personalized ? contextInterests : [],
                    searchTerms: personalized ? mergedSearchTerms : [],
                    behaviorVector: personalized ? mergedBehaviorVector : {},
                    historyStrength: personalized ? mergedHistoryStrength : 0,
                    modelScore,
                    predictedCtrProbability: predictedCtr,
                    trustScore,
                });
                const placementSignal = placementSignals[campaign.id];
                const fatigueMultiplier = creativeFatigueMultiplier(
                    placementSignal,
                    predictedCtr
                );
                const placementMemoryMultiplier = placementWinRateMemoryMultiplier(
                    placementSignal,
                    predictedCtr
                );
                const creativeVariantMultiplier = creativeVariantTestingMultiplier(
                    placementSignal,
                    predictedCtr
                );
                const bidPressureMultiplier = bidPressureMemoryMultiplier(
                    campaign,
                    bidLandscape,
                    predictedCtr
                );
                const pacingMultiplier = budgetPacingMultiplier(campaign);
                const creativeVariantSignature = campaignCreativeVariantSignature(campaign);
                const combinedScore =
                    auctionScore *
                    placementPriorityMultiplier(campaign, adUnit, slot) *
                    fatigueMultiplier *
                    placementMemoryMultiplier *
                    creativeVariantMultiplier *
                    bidPressureMultiplier;

                return {
                    campaign,
                    combinedScore,
                    ruleScore,
                    modelScore,
                    predictedCtr,
                    trustScore,
                    confidence,
                    explorationBonus,
                    sampleSize,
                    fatigueMultiplier,
                    placementMemoryMultiplier,
                    creativeVariantMultiplier,
                    bidPressureMultiplier,
                    pacingMultiplier,
                    creativeVariantSignature,
                };
            })
            .sort((a, b) => b.combinedScore - a.combinedScore);
    };

    const shadowRankingEnabled = isShadowRankingEnabled();

    if (personalizationEnabled) {
        [scoredCandidates, shadowScoredCandidates] = await Promise.all([
            buildRankedCandidates(deliverySafeCampaigns, true),
            shadowRankingEnabled
                ? buildRankedCandidates(
                      deliverySafeCampaigns,
                      true,
                      getShadowRankingScoreOptions()
                  )
                : Promise.resolve([] as DecisionCandidate[]),
        ]);
        strategicPick = pickCandidateWithStrategy(scoredCandidates);
        const averageConfidence = averageModelConfidence(scoredCandidates);
        if (scoredCandidates.length > 1 && averageConfidence < 0.18) {
            const randomPool = scoredCandidates.slice(
                0,
                Math.min(Math.max(AD_CANDIDATE_POOL_SIZE, 4), scoredCandidates.length)
            );
            strategicPick = {
                selected: randomPool[Math.floor(Math.random() * randomPool.length)],
                mode: 'explore_random',
                pool: randomPool,
            };
        }
    } else {
        [scoredCandidates, shadowScoredCandidates] = await Promise.all([
            buildRankedCandidates(deliverySafeCampaigns, false),
            shadowRankingEnabled
                ? buildRankedCandidates(
                      deliverySafeCampaigns,
                      false,
                      getShadowRankingScoreOptions()
                  )
                : Promise.resolve([] as DecisionCandidate[]),
        ]);
        const privacyPool = scoredCandidates.slice(0, Math.min(4, scoredCandidates.length));
        const randomizedPool = shuffleCandidates(privacyPool);
        const selected =
            Math.random() < 0.38 && randomizedPool.length > 1
                ? randomizedPool[0]
                : privacyPool[0];
        strategicPick = {
            selected: selected || scoredCandidates[0],
            mode: 'privacy_random',
            pool: privacyPool.length ? privacyPool : scoredCandidates,
        };
        const averageConfidence = averageModelConfidence(scoredCandidates);
        if (scoredCandidates.length > 1 && averageConfidence < 0.18) {
            const randomPool = scoredCandidates.slice(
                0,
                Math.min(Math.max(AD_CANDIDATE_POOL_SIZE, 5), scoredCandidates.length)
            );
            strategicPick = {
                selected: randomPool[Math.floor(Math.random() * randomPool.length)],
                mode: 'privacy_random',
                pool: randomPool,
            };
        }
    }

    if (!strategicPick) {
        return null;
    }
    const fallbackPool = [
        strategicPick.selected,
        ...scoredCandidates.filter(
            (item) => item.campaign.id !== strategicPick.selected.campaign.id
        ),
    ];
    const recentCampaignId = await getRecentCampaignForAdUnit(adUnit.id, ip);
    const prioritizedPool = recentCampaignId
        ? [...fallbackPool].sort((a, b) => {
              const aRecent = a.campaign.id === recentCampaignId ? 1 : 0;
              const bRecent = b.campaign.id === recentCampaignId ? 1 : 0;
              return aRecent - bRecent;
          })
        : fallbackPool;

    let selected: DecisionCandidate | null = null;
    let selectedImageUrl: string | null = null;
    let selectedUsedPlaceholder = false;
    let selectionMode: SelectionMode = strategicPick.mode;
    for (let i = 0; i < prioritizedPool.length; i += 1) {
        const candidate = prioritizedPool[i];
        const isTextOnlyCreative = campaignAssetMode(candidate.campaign) === 'TEXT_ONLY';
        let creativeAsset = {
            available: true,
            imageUrl: null as string | null,
            usedPlaceholder: false,
        };
        if (!isTextOnlyCreative) {
            creativeAsset = await resolveCreativeAsset(
                candidate.campaign.image_url,
                candidate.campaign.title
            );
            if (!creativeAsset.available || !creativeAsset.imageUrl) {
                continue;
            }
        }

        const allowed = await consumeIpFrequencyPermit(candidate.campaign.id, adUnit.id, ip);
        if (!allowed) {
            continue;
        }
        const storedFrequency = policies.get(candidate.campaign.id)?.frequency_policy;
        if (storedFrequency != null) {
            try {
                const policy = parseCampaignFrequencyPolicy(storedFrequency)!;
                const key = frequencyReservationKey(policy, candidate.campaign.id, adUnit.id,
                    personalizationEnabled, normalizedVisitorId, normalizedNetworkUserKey);
                // Configured limits require consent, an identifier and the shared counter.
                if (!key || !await reserveSharedWindow(key, policy.windowSeconds, policy.limit)) continue;
            } catch {
                continue;
            }
        }

        selected = candidate;
        selectedImageUrl = creativeAsset.imageUrl;
        selectedUsedPlaceholder = creativeAsset.usedPlaceholder;
        if (i > 0) {
            selectionMode = 'fallback_ranked';
        }
        break;
    }

    if (!selected) {
        logNoFill('no_creative_asset_or_ip_permit', {
            ad_unit_id: adUnit.id,
            request_host: requestHost,
            country: countryCode,
            delivery_safe_campaigns: deliverySafeCampaigns.length,
            prioritized_pool: prioritizedPool.length,
        });
        return null;
    }

    const winner = selected.campaign;
    const shadowSelected = shadowScoredCandidates[0] || null;
    const shadowDiverged = Boolean(
        shadowSelected && shadowSelected.campaign.id !== winner.id
    );
    const strategicBidValues = strategicPick.pool
        .map((candidate) => normalizedCampaignBidValue(candidate.campaign))
        .filter((value) => Number.isFinite(value) && value > 0);
    if (strategicBidValues.length > 0) {
        const poolAverageBid =
            strategicBidValues.reduce((sum, value) => sum + value, 0) / strategicBidValues.length;
        const poolMaxBid = Math.max(...strategicBidValues);
        updatePlacementBidLandscape(
            placementKey,
            normalizedCampaignBidValue(winner),
            poolAverageBid,
            poolMaxBid
        ).catch(() => {
            // Ignore bid landscape updates in request path.
        });
    }
    const winnerPayload = campaignCreativePayloadRecord(winner);
    const resolvedAdsPerPage = Math.max(1, Math.min(10, Number(adUnit.ads_per_page || 1)));

    const winnerMode = detectCreativeMode(winner.target_url);
    const winnerTarget = toPublicTargetUrl(winner.target_url);
    const clickContextToken = encodeClickContext({
        cid: winner.id,
        uid: adUnit.id,
        i: contextInterests.slice(0, 8),
        h: mergedHistoryStrength,
        n: crypto.randomBytes(8).toString('base64url'),
        exp: Math.floor(Date.now() / 1000) + Math.max(120, Math.min(IMPRESSION_TOKEN_TTL_SECONDS, 1800)),
    });
    const clickUrlSuffix = normalizedNetworkUserKey
        ? `&nuid=${encodeURIComponent(normalizedNetworkUserKey)}`
        : '';
    const clickUrl =
        winnerMode === CREATIVE_MODE_IMAGE_ONLY
            ? null
            : `/click?cid=${winner.id}&uid=${adUnit.id}&ctx=${encodeURIComponent(clickContextToken)}${clickUrlSuffix}`;

    const impressionNonce = crypto.randomBytes(9).toString('base64url');
    const rtbCharge = rtbCpmOnly ? resolveEventCharge(winner, 'impression', {
        predictedCtr: selected.predictedCtr, trustScore: selected.trustScore,
        confidence: selected.confidence, modelScore: selected.modelScore,
        seed: `${winner.id}:${adUnit.id}:${ip}:${impressionNonce}`,
    }, winnerMode, campaignCreativeMediaType(winner.creative_payload)) : undefined;
    const impressionToken = encodeImpressionToken({
        cid: winner.id,
        uid: adUnit.id,
        n: impressionNonce,
        ...(rtbCharge !== undefined ? { b: rtbCharge } : {}),
        exp: Math.floor(Date.now() / 1000) + IMPRESSION_TOKEN_TTL_SECONDS,
        d: deviceType,
        p: Number.isFinite(Number(selected.predictedCtr)) ? Number(selected.predictedCtr) : null,
        t: Number.isFinite(Number(selected.trustScore)) ? Number(selected.trustScore) : null,
        c: Number.isFinite(Number(selected.confidence)) ? Number(selected.confidence) : null,
        m: Number.isFinite(Number(selected.modelScore)) ? Number(selected.modelScore) : null,
        i: contextInterests.slice(0, 6),
    });
    setRecentCampaignForAdUnit(adUnit.id, ip, winner.id).catch(() => {
        // Ignore cache updates in request path.
    });
    recordOptimizerDecisionEvent({
        requestId,
        liveCampaignId: winner.id,
        shadowCampaignId: shadowSelected?.campaign.id || null,
        adUnitId: adUnit.id,
        siteCode,
        slot,
        country: countryCode,
        deviceTarget: deviceType,
        platform: inventoryPlatform,
        selectionMode,
        candidatePoolSize: strategicPick.pool.length,
        shadowPoolSize: shadowScoredCandidates.length,
        shadowDiverged,
        live: {
            combinedScore: selected.combinedScore,
            ruleScore: selected.ruleScore,
            modelScore: selected.modelScore,
            predictedCtr: selected.predictedCtr,
            trustScore: selected.trustScore,
            confidence: selected.confidence,
        },
        shadow: shadowSelected
            ? {
                  combinedScore: shadowSelected.combinedScore,
                  modelScore: shadowSelected.modelScore,
                  predictedCtr: shadowSelected.predictedCtr,
                  trustScore: shadowSelected.trustScore,
                  confidence: shadowSelected.confidence,
              }
            : null,
        metadata: {
            request_host: requestHost,
            personalization_enabled: personalizationEnabled,
            optimizer_placement_key: placementKey,
            context_interests: contextInterests.slice(0, 8),
            search_terms: mergedSearchTerms.slice(0, 8),
            top_live_candidates: strategicPick.pool.slice(0, 3).map((candidate) => ({
                campaign_id: candidate.campaign.id,
                combined_score: Number.parseFloat(candidate.combinedScore.toFixed(4)),
                predicted_ctr: candidate.predictedCtr,
                trust_score: candidate.trustScore,
                fatigue_multiplier: Number.parseFloat(candidate.fatigueMultiplier.toFixed(4)),
                placement_memory_multiplier: Number.parseFloat(
                    candidate.placementMemoryMultiplier.toFixed(4)
                ),
                creative_variant_multiplier: Number.parseFloat(
                    candidate.creativeVariantMultiplier.toFixed(4)
                ),
                bid_pressure_multiplier: Number.parseFloat(
                    candidate.bidPressureMultiplier.toFixed(4)
                ),
                pacing_multiplier: Number.parseFloat(candidate.pacingMultiplier.toFixed(4)),
                creative_variant_signature: candidate.creativeVariantSignature,
            })),
            top_shadow_candidates: shadowScoredCandidates.slice(0, 3).map((candidate) => ({
                campaign_id: candidate.campaign.id,
                combined_score: Number.parseFloat(candidate.combinedScore.toFixed(4)),
                predicted_ctr: candidate.predictedCtr,
                trust_score: candidate.trustScore,
                fatigue_multiplier: Number.parseFloat(candidate.fatigueMultiplier.toFixed(4)),
                placement_memory_multiplier: Number.parseFloat(
                    candidate.placementMemoryMultiplier.toFixed(4)
                ),
                creative_variant_multiplier: Number.parseFloat(
                    candidate.creativeVariantMultiplier.toFixed(4)
                ),
                bid_pressure_multiplier: Number.parseFloat(
                    candidate.bidPressureMultiplier.toFixed(4)
                ),
                pacing_multiplier: Number.parseFloat(candidate.pacingMultiplier.toFixed(4)),
                creative_variant_signature: candidate.creativeVariantSignature,
            })),
        },
    }).catch(() => {
        // Ignore optimizer logging failures in request path.
    });

    return {
        campaign_id: winner.id,
        title: winner.title,
        description: winner.description || null,
        image_url: selectedImageUrl || winner.image_url,
        target_url: winnerTarget,
        click_url: clickUrl,
        creative_mode: winnerMode,
        creative_payload: buildCreativePayloadForServeResponse(winnerPayload),
        ad_unit_id: adUnit.id,
        ad_unit_name: adUnit.name,
        placement: adUnit.placement || null,
        ads_per_page: resolvedAdsPerPage,
        ad_size: winner.ad_size,
        predicted_ctr: selected.predictedCtr,
        trust_score: selected.trustScore,
        expected_ctr: winner.expected_ctr || null,
        impression_token: impressionToken,
        ...(rtbCharge !== undefined ? { rtb_bid_cpm: rtbCharge * 1000 } : {}),
        refresh_interval_seconds: adUnit.refresh_interval_seconds || 0,
        ...(ALLOW_AD_DEBUG_META && includeDecisionMeta
            ? {
                  decision_meta: {
                      mode: selectionMode,
                      used_placeholder_creative: selectedUsedPlaceholder,
                      candidate_pool_size: strategicPick.pool.length,
                      selected_campaign_id: winner.id,
                      selected_scores: {
                          combined: Number.parseFloat(selected.combinedScore.toFixed(4)),
                          rule: Number.parseFloat(selected.ruleScore.toFixed(4)),
                          model: Number.parseFloat(selected.modelScore.toFixed(4)),
                          fatigue_multiplier: Number.parseFloat(
                              selected.fatigueMultiplier.toFixed(4)
                          ),
                          placement_memory_multiplier: Number.parseFloat(
                              selected.placementMemoryMultiplier.toFixed(4)
                          ),
                          creative_variant_multiplier: Number.parseFloat(
                              selected.creativeVariantMultiplier.toFixed(4)
                          ),
                          bid_pressure_multiplier: Number.parseFloat(
                              selected.bidPressureMultiplier.toFixed(4)
                          ),
                          pacing_multiplier: Number.parseFloat(
                              selected.pacingMultiplier.toFixed(4)
                          ),
                          creative_variant_signature: selected.creativeVariantSignature,
                          confidence: Number.parseFloat(
                              clampScore(Number(selected.confidence || 0), 0, 1).toFixed(4)
                          ),
                          exploration_bonus: Number.parseFloat(
                              clampScore(Number(selected.explorationBonus || 0), 0, 3).toFixed(5)
                          ),
                      },
                      top_candidates: strategicPick.pool.slice(0, 3).map((candidate) => ({
                          campaign_id: candidate.campaign.id,
                          combined_score: Number.parseFloat(candidate.combinedScore.toFixed(4)),
                          predicted_ctr: candidate.predictedCtr,
                          trust_score: candidate.trustScore,
                          confidence: candidate.confidence,
                          fatigue_multiplier: Number.parseFloat(
                              candidate.fatigueMultiplier.toFixed(4)
                          ),
                          placement_memory_multiplier: Number.parseFloat(
                              candidate.placementMemoryMultiplier.toFixed(4)
                          ),
                          creative_variant_multiplier: Number.parseFloat(
                              candidate.creativeVariantMultiplier.toFixed(4)
                          ),
                          bid_pressure_multiplier: Number.parseFloat(
                              candidate.bidPressureMultiplier.toFixed(4)
                          ),
                          pacing_multiplier: Number.parseFloat(
                              candidate.pacingMultiplier.toFixed(4)
                          ),
                          creative_variant_signature: candidate.creativeVariantSignature,
                          exploration_bonus: candidate.explorationBonus,
                          sample_size: candidate.sampleSize,
                      })),
                      context_signals: {
                          consent: personalizationEnabled,
                          interests: contextInterests.slice(0, 8),
                          search_terms: mergedSearchTerms.slice(0, 8),
                          history_strength: Number.parseFloat(
                              clamp(mergedHistoryStrength, 0, 1).toFixed(4)
                          ),
                      },
                      shadow_ranking: {
                          enabled: shadowRankingEnabled,
                          diverged: shadowDiverged,
                          selected_campaign_id: shadowSelected?.campaign.id || null,
                          selected_scores: shadowSelected
                              ? {
                                    combined: Number.parseFloat(
                                        shadowSelected.combinedScore.toFixed(4)
                                    ),
                                    model: Number.parseFloat(shadowSelected.modelScore.toFixed(4)),
                                    confidence: Number.parseFloat(
                                        clampScore(
                                            Number(shadowSelected.confidence || 0),
                                            0,
                                            1
                                        ).toFixed(4)
                                    ),
                                }
                              : null,
                      },
                  },
              }
            : {}),
    };
}

async function logImpression(
    campaignId: string,
    adUnitId: string,
    publisherUserId: string,
    placementKey: string,
    ip: string,
    country: string,
    userAgent: string | undefined,
    trainingContext: TrainingContext,
    billingSignal: BillingSignal,
    fixedCharge?: number
): Promise<boolean> {
    try {
        let billedAmountRecorded = 0;
        let creativeVariantSignature = 'unknown';
        const eventTime = new Date();
        const impressionStored = await runCampaignBillingTransaction(campaignId, eventTime, true, async (tx, baseline) => {
            const campaign = await tx.campaign.findUnique({
                where: { id: campaignId },
                select: {
                    title: true,
                    description: true,
                    bid_amount: true,
                    billing_model: true,
                    status: true,
                    spent: true,
                    budget: true,
                    target_url: true,
                    creative_payload: true,
                },
            });

            if (!campaign || campaign.status !== CampaignStatus.ACTIVE) {
                return false;
            }

            const creativePayload =
                campaign.creative_payload &&
                typeof campaign.creative_payload === 'object' &&
                !Array.isArray(campaign.creative_payload)
                    ? (campaign.creative_payload as Record<string, unknown>)
                    : {};
            creativeVariantSignature = creativeVariantSignatureFromParts(
                creativePayload,
                campaign.title,
                campaign.description
            );
            if (fixedCharge !== undefined &&
                normalizeBillingModel(campaign.billing_model) !== CampaignBillingModel.CPM) return false;
            const incrementBy = fixedCharge ?? resolveEventCharge(
                campaign,
                'impression',
                billingSignal,
                detectCreativeMode(campaign.target_url),
                campaignCreativeMediaType(campaign.creative_payload)
            );
            billedAmountRecorded = incrementBy;
            const shouldBill = incrementBy > 0;
            if (shouldBill) {
                if (!await reserveCampaignCharge(tx, campaignId, incrementBy, eventTime, baseline)) return false;
            }

            const { publisherShare, platformFee } = splitBilledAmount(incrementBy);

            const createdImpression = await tx.impression.create({
                data: {
                    campaign_id: campaignId,
                    ad_unit_id: adUnitId,
                    billed_amount: incrementBy,
                    publisher_earnings: publisherShare,
                    platform_fee: platformFee,
                    ip,
                    country,
                    user_agent: userAgent,
                    created_at: eventTime,
                },
            });

            if (publisherUserId && publisherShare > 0) {
                await tx.user.updateMany({
                    where: { id: publisherUserId },
                    data: { wallet_balance: { increment: publisherShare } },
                });
                await tx.paymentTransaction.create({
                    data: {
                        user_id: publisherUserId,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: publisherShare,
                        currency: 'INR',
                        provider: 'publisher_impression_revenue',
                        notes: withLedgerMetadata(
                            {
                                source: 'ad_impression',
                                campaign_id: campaignId,
                                ad_unit_id: adUnitId,
                                billed_amount: incrementBy,
                                platform_fee: platformFee,
                            },
                            {
                                bucket: 'WALLET',
                                effectAmount: publisherShare,
                                event: 'publisher_impression_revenue',
                                referenceType: 'impression',
                                referenceId: createdImpression.id,
                                retentionUntil: buildRetentionUntil({
                                    baseline: createdImpression.created_at,
                                    minimumDays: 365,
                                }),
                            }
                        ),
                    },
                });
            }

            return true;
        });

        if (!impressionStored) {
            return false;
        }

        recordOptimizerFeedbackEvent({
            eventType: 'impression',
            campaignId,
            adUnitId,
            country,
            deviceTarget: trainingContext.deviceTarget,
            platform: trainingContext.platform,
            modelVariant: 'live',
            predictedCtr: billingSignal.predictedCtr,
            trustScore: billingSignal.trustScore,
            confidence: billingSignal.confidence,
            modelScore: billingSignal.modelScore,
            billedAmount: billedAmountRecorded,
            metadata: {
                placement_key: placementKey,
                creative_mode: trainingContext.creativeMode,
                creative_variant_signature: creativeVariantSignature,
                interests: trainingContext.interests.slice(0, 8),
            },
        }).catch(() => {
            // Ignore optimizer feedback logging failures in request path.
        });

        updateCampaignPlacementLearning(
            campaignId,
            placementKey,
            creativeVariantSignature,
            'impression'
        ).catch(() => {
            // Ignore placement learning failures in request path.
        });

        queueOptimizerTrainingSignal(
            {
                ...trainingContext,
                label: 0,
            },
            {
                source: 'viewable_impression',
                metadata: {
                    placement_key: placementKey,
                    creative_variant_signature: creativeVariantSignature,
                },
            }
        ).catch(() => {
            // Ignore offline training queue failures in request path.
        });

        trainRealtimeModel({
            ...trainingContext,
            label: 0,
            ip,
            userAgent,
            dwellTimeMs: 1500,
        }).catch(() => {
            // Ignore model updates in request path.
        });
        return true;
    } catch (err) {
        if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            (err.code === 'P2003' || err.code === 'P2025' || err.code === 'P2028')
        ) {
            // Campaign may be deleted between ad selection and async logging.
            return false;
        }

        logAdServiceError('Impression logging error', err);
        return false;
    }
}

export async function recordViewableImpression(
    campaignId: string,
    adUnitId: string,
    impressionToken: string,
    ip: string,
    country: string,
    userAgent?: string,
    visitorId?: string,
    networkUserKey?: string
): Promise<{ recorded: boolean; reason?: string }> {
    const tokenPayload = decodeImpressionToken(impressionToken);
    if (!tokenPayload) {
        return { recorded: false, reason: 'invalid_token' };
    }

    if (tokenPayload.cid !== campaignId || tokenPayload.uid !== adUnitId) {
        return { recorded: false, reason: 'token_mismatch' };
    }

    const nonceReserved = await reserveEventNonce(
        'viewable-impression',
        tokenPayload.n,
        tokenPayload.exp
    );
    if (!nonceReserved) {
        return { recorded: false, reason: 'duplicate' };
    }

    const [adUnit, campaignMeta] = await Promise.all([
        prisma.adUnit.findUnique({
            where: { id: adUnitId },
            select: {
                id: true,
                category: true,
                platform: true,
                placement: true,
                is_archived: true,
                publisher: {
                    select: {
                        user_id: true,
                        status: true,
                        domain_verified: true,
                        verification_method: true,
                        is_archived: true,
                    },
                },
            },
        }),
        prisma.campaign.findUnique({
            where: { id: campaignId },
            select: {
                id: true,
                category: true,
                platform: true,
                target_url: true,
            },
        }),
    ]);

    if (!adUnit || !campaignMeta) {
        return { recorded: false, reason: 'not_found' };
    }

    if (
        adUnit.is_archived ||
        adUnit.publisher.is_archived ||
        adUnit.publisher.status !== PublisherStatus.APPROVED ||
        !adUnit.publisher.domain_verified || adUnit.publisher.verification_method === 'AUTO'
    ) {
        return { recorded: false, reason: 'publisher_inactive' };
    }

    const normalizedDevice = tokenPayload.d || detectDeviceFromUserAgent(userAgent);
    const billingSignal: BillingSignal = {
        predictedCtr: tokenPayload.p,
        trustScore: tokenPayload.t,
        confidence: tokenPayload.c,
        modelScore: tokenPayload.m,
        seed: `${campaignId}:${adUnitId}:${ip}:${tokenPayload.n}`,
    };

    const recorded = await logImpression(
        campaignId,
        adUnitId,
        adUnit.publisher.user_id,
        optimizerPlacementKey(undefined, adUnit),
        ip,
        normalizeCountry(country),
        userAgent,
        {
            campaignId,
            campaignCategory: campaignMeta.category,
            adUnitCategory: adUnit.category,
            interests: Array.isArray(tokenPayload.i) ? tokenPayload.i : [],
            deviceTarget: normalizedDevice,
            platform: adUnit.platform,
            creativeMode: detectCreativeMode(campaignMeta.target_url),
        },
        billingSignal,
        tokenPayload.b
    );

    if (recorded) {
        // ── ENTERPRISE UPGRADE: Fire & Forget Big Data Event Stream ──
        streamAdEvent({
            campaign_id: campaignId,
            ad_unit_id: adUnitId,
            event_type: 'viewable_impression',
            visitor_id: visitorId || '',
            network_user_key: networkUserKey || '',
            ip_address: ip,
            user_agent: userAgent || '',
            timestamp: Date.now(),
            fraud_score: 0.0 // Could be derived from Datadog/Maxmind later
        }).catch(() => {});

        const impressionPlacementKey = optimizerPlacementKey(undefined, adUnit);
        recordOptimizerFeedbackEvent({
            eventType: 'viewable_impression',
            campaignId,
            adUnitId,
            country: normalizeCountry(country),
            deviceTarget: normalizedDevice,
            platform: adUnit.platform,
            modelVariant: 'live',
            predictedCtr: tokenPayload.p,
            trustScore: tokenPayload.t,
            confidence: tokenPayload.c,
            modelScore: tokenPayload.m,
            metadata: {
                placement_key: impressionPlacementKey,
                interests: Array.isArray(tokenPayload.i) ? tokenPayload.i.slice(0, 8) : [],
            },
        }).catch(() => {
            // Ignore optimizer feedback logging failures in request path.
        });
        const safeVisitorId = normalizeVisitorId(visitorId);
        const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey);
        if (safeVisitorId) {
            markVisitorCampaignImpression(campaignId, adUnitId, safeVisitorId).catch(() => {
                // Ignore visitor cap cache failures.
            });
        }
        if (safeNetworkUserKey) {
            markNetworkUserCampaignImpression(campaignId, safeNetworkUserKey).catch(() => {
                // Ignore network-user cap cache failures.
            });
            upsertNetworkUserProfile(safeNetworkUserKey, {
                event: 'impression',
                interests: Array.isArray(tokenPayload.i) ? tokenPayload.i : [],
                campaignCategory: campaignMeta.category,
            }).catch(() => {
                // Ignore profile cache updates in request path.
            });
        }
    }

    return { recorded };
}

export async function handleClick(
    campaignId: string,
    adUnitId: string | undefined,
    ip: string,
    country: string,
    userAgent?: string,
    referer?: string,
    contextToken?: string,
    networkUserKey?: string
) {
    const campaign = await prisma.campaign.findUnique({
        where: { id: campaignId },
        select: {
            title: true,
            description: true,
            target_url: true,
            conversion_tracking_since: true,
            status: true,
            category: true,
            platform: true,
            bid_amount: true,
            billing_model: true,
            expected_ctr: true,
            spent: true,
            budget: true,
            creative_payload: true,
        },
    });

    if (!campaign || campaign.status !== CampaignStatus.ACTIVE) {
        return null;
    }

    if (isBannerOnlyTargetUrl(campaign.target_url)) {
        return null;
    }

    let adUnitCategory = campaign.category;
    let publisherUserIdForClick: string | null = null;
    const clickContext = decodeClickContext(contextToken);
    let trustedClick = Boolean(
        adUnitId && clickContext && clickContext.cid === campaignId && clickContext.uid === adUnitId
    );
    let clickPlacementKey = `${String(campaign.platform || 'WEB').toUpperCase()}:DISPLAY:CLICK`;
    const clickInterests = Array.from(
        new Set([...(clickContext?.i || []), ...inferInterestsFromUrl(referer)])
    ).slice(0, 8);
    if (!adUnitId) {
        trustedClick = false;
    }

    const suspiciousUserAgent = isSuspiciousUserAgent(userAgent);
    if (suspiciousUserAgent) {
        trustedClick = false;
    }

    if (trustedClick && !(await consumeClickPermit(campaignId, adUnitId, ip))) {
        trustedClick = false;
    }

    if (adUnitId) {
        const adUnit = await prisma.adUnit.findUnique({
            where: { id: adUnitId },
            select: {
                id: true,
                category: true,
                platform: true,
                placement: true,
                is_archived: true,
                publisher: {
                    select: {
                        domain: true,
                        integration_code: true,
                        user_id: true,
                        is_archived: true,
                        status: true,
                        domain_verified: true,
                        verification_method: true,
                    },
                },
            },
        });
        if (adUnit) {
            if (
                adUnit.is_archived ||
                adUnit.publisher.is_archived ||
                adUnit.publisher.status !== PublisherStatus.APPROVED ||
                !adUnit.publisher.domain_verified ||
                adUnit.publisher.verification_method === 'AUTO' ||
                adUnit.platform !== campaign.platform
            ) {
                trustedClick = false;
            }
            adUnitCategory = adUnit.category;
            publisherUserIdForClick = adUnit.publisher.user_id;
            clickPlacementKey = optimizerPlacementKey(undefined, adUnit);

            const refererHost = readHostFromUrl(referer);
            if (refererHost) {
                if (!adUnit.publisher.integration_code) {
                    trustedClick = false;
                } else {
                    const allowedPublishers = await prisma.publisher.findMany({
                        where: {
                            integration_code: adUnit.publisher.integration_code,
                            status: PublisherStatus.APPROVED,
                            domain_verified: true,
                            is_archived: false,
                            OR: [{ verification_method: null }, { verification_method: { not: 'AUTO' } }],
                        },
                        select: { domain: true },
                        take: 100,
                    });
                    if (
                        allowedPublishers.length === 0 ||
                        !allowedPublishers.some((row) => isDomainMatch(refererHost, row.domain))
                    ) {
                        trustedClick = false;
                    }
                }
            }
        } else {
            trustedClick = false;
        }
    }

    if (
        trustedClick &&
        clickContext &&
        !(await reserveEventNonce('click', clickContext.n, clickContext.exp))
    ) {
        trustedClick = false;
    }

    if (trustedClick) {
        const safeNetworkUserKey = normalizeNetworkUserKey(networkUserKey);
        const clickCreativeMode = detectCreativeMode(campaign.target_url);
        const clickDeviceTarget = detectDeviceFromUserAgent(userAgent);
        const clickCreativePayload =
            campaign.creative_payload &&
            typeof campaign.creative_payload === 'object' &&
            !Array.isArray(campaign.creative_payload)
                ? (campaign.creative_payload as Record<string, unknown>)
                : {};
        const clickCreativeVariantSignature = creativeVariantSignatureFromParts(
            clickCreativePayload,
            campaign.title,
            campaign.description
        );
        const realtimeScore = await scoreCampaignBatch([
            {
                campaignId,
                campaignCategory: campaign.category,
                adUnitCategory,
                interests: clickInterests,
                deviceTarget: clickDeviceTarget,
                platform: campaign.platform,
                creativeMode: clickCreativeMode,
                bidAmount: campaign.bid_amount,
            },
        ]).catch(() => ({} as Record<string, Record<string, number>>));
        const model = realtimeScore[campaignId];
        const billingSignal: BillingSignal = {
            predictedCtr: Number.isFinite(model?.predicted_ctr)
                ? Number(model?.predicted_ctr || 0)
                : normalizeExpectedCtrProbability(campaign.expected_ctr),
            trustScore: Number.isFinite(model?.trust_score) ? Number(model?.trust_score || 0) : 1,
            confidence: Number.isFinite(model?.confidence) ? Number(model?.confidence || 0) : 0,
            modelScore: Number.isFinite(model?.score) ? Number(model?.score || 0) : 0,
            seed: `${campaignId}:${adUnitId || 'na'}:${ip}:${Date.now()}`,
        };
        const billedAmount = resolveEventCharge(
            campaign,
            'click',
            billingSignal,
            clickCreativeMode,
            campaignCreativeMediaType(campaign.creative_payload)
        );
        const { publisherShare, platformFee } = splitBilledAmount(billedAmount);

        const eventTime = new Date();
        const clickStored = await runCampaignBillingTransaction(campaignId, eventTime, billedAmount > 0, async (tx, baseline) => {
            if (billedAmount > 0) {
                if (!await reserveCampaignCharge(tx, campaignId, billedAmount, eventTime, baseline)) return false;
            } else if (!(await tx.campaign.findFirst({
                where: { id: campaignId, status: CampaignStatus.ACTIVE },
                select: { id: true },
            }))) {
                return false;
            }

            const createdClick = await tx.click.create({
                data: {
                    campaign_id: campaignId,
                    ad_unit_id: adUnitId,
                    billed_amount: billedAmount,
                    publisher_earnings: publisherShare,
                    platform_fee: platformFee,
                    ip,
                    country,
                    user_agent: userAgent,
                    referer,
                    created_at: eventTime,
                },
            });

            if (publisherUserIdForClick && publisherShare > 0) {
                await tx.user.updateMany({
                    where: { id: publisherUserIdForClick },
                    data: { wallet_balance: { increment: publisherShare } },
                });
                await tx.paymentTransaction.create({
                    data: {
                        user_id: publisherUserIdForClick,
                        type: PaymentType.ADJUSTMENT,
                        status: PaymentStatus.SUCCESS,
                        amount: publisherShare,
                        currency: 'INR',
                        provider: 'publisher_click_revenue',
                        notes: withLedgerMetadata(
                            {
                                source: 'ad_click',
                                campaign_id: campaignId,
                                ad_unit_id: adUnitId,
                                billed_amount: billedAmount,
                                platform_fee: platformFee,
                                referer: referer || null,
                            },
                            {
                                bucket: 'WALLET',
                                effectAmount: publisherShare,
                                event: 'publisher_click_revenue',
                                referenceType: 'click',
                                referenceId: createdClick.id,
                                retentionUntil: buildRetentionUntil({
                                    baseline: createdClick.created_at,
                                    minimumDays: 365,
                                }),
                            }
                        ),
                    },
                });
            }
            return createdClick.id;
        }).catch((err) => {
            logAdServiceError('Click logging error', err);
            return false;
        });
        if (typeof clickStored !== 'string') return toPublicTargetUrl(campaign.target_url);

        streamAdEvent({
            campaign_id: campaignId,
            ad_unit_id: adUnitId || '',
            event_type: 'click',
            visitor_id: '',
            network_user_key: safeNetworkUserKey || '',
            ip_address: ip,
            user_agent: userAgent || '',
            timestamp: Date.now(),
            fraud_score: 0.0
        }).catch(() => {});
        recordOptimizerFeedbackEvent({
            eventType: 'click',
            campaignId,
            adUnitId,
            country: normalizeCountry(country),
            deviceTarget: clickDeviceTarget,
            platform: campaign.platform,
            modelVariant: 'live',
            predictedCtr: billingSignal.predictedCtr,
            trustScore: billingSignal.trustScore,
            confidence: billingSignal.confidence,
            modelScore: billingSignal.modelScore,
            billedAmount,
            metadata: {
                trusted_click: true,
                placement_key: clickPlacementKey,
                creative_mode: clickCreativeMode,
                creative_variant_signature: clickCreativeVariantSignature,
                interests: clickInterests.slice(0, 8),
            },
        }).catch(() => {
            // Ignore optimizer feedback logging failures in request path.
        });

        updateCampaignPlacementLearning(
            campaignId,
            clickPlacementKey,
            clickCreativeVariantSignature,
            'click'
        ).catch(() => {
            // Ignore placement learning failures in request path.
        });

        queueOptimizerTrainingSignal(
            {
                campaignId,
                campaignCategory: campaign.category,
                adUnitCategory,
                interests: clickInterests,
                deviceTarget: clickDeviceTarget,
                platform: campaign.platform,
                creativeMode: clickCreativeMode,
                label: 1,
            },
            {
                source: 'trusted_click',
                metadata: {
                    placement_key: clickPlacementKey,
                    creative_variant_signature: clickCreativeVariantSignature,
                },
            }
        ).catch(() => {
            // Ignore offline training queue failures in request path.
        });

        trainRealtimeModel({
            campaignId,
            campaignCategory: campaign.category,
            adUnitCategory,
            interests: clickInterests,
            deviceTarget: clickDeviceTarget,
            platform: campaign.platform,
            creativeMode: clickCreativeMode,
            label: 1,
            ip,
            userAgent,
            dwellTimeMs: 2500, // Approximate click dwell
        }).catch(() => {
            // Ignore model updates in request path.
        });
        if (safeNetworkUserKey) {
            upsertNetworkUserProfile(safeNetworkUserKey, {
                event: 'click',
                interests: clickInterests,
                campaignCategory: campaign.category,
            }).catch(() => {
                // Ignore profile cache updates in request path.
            });
        }
        return attachConversionClickId(toPublicTargetUrl(campaign.target_url),
            campaign.conversion_tracking_since && typeof clickStored === 'string' ? clickStored : null);
    }

    return toPublicTargetUrl(campaign.target_url);
}
