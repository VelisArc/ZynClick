/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { AdCategory, DeviceTarget, InventoryPlatform, Prisma } from '@prisma/client';
import { Agent } from 'undici';
import prisma from '../lib/prisma';
import { CreativeMode, CREATIVE_MODE_IMAGE_ONLY } from '../constants/campaign';
import { getCache, redis, setCache } from '../lib/redis';

const MODEL_CACHE_KEY = 'realtime_ctr_model_v2';
const MODEL_CALIBRATION_KEY = 'realtime_ctr_calibration_v2';
const MODEL_STATE_VERSION = 3;
const MODEL_TTL_SECONDS = 60 * 60 * 24 * 30;
const MODEL_CALIBRATION_TTL_SECONDS = 60 * 60 * 24 * 14;

// ── Advanced ML Hyperparameters ─────────────────────────────────────
const BASE_LEARNING_RATE = 0.062;
const POSITIVE_WEIGHT = 8.5;
const NEGATIVE_WEIGHT = 0.32;
const L2_REGULARIZATION = 0.001;
const L1_REGULARIZATION = 0.00008;
const MAX_WEIGHT = 8;
const GRADIENT_CLIP_THRESHOLD = 2.5;
const MOMENTUM_BETA = 0.92;
const ADAGRAD_EPSILON = 1e-7;
const ADAGRAD_INITIAL_ACCUMULATOR = 0.1;

// ── Multi-Resolution Decay (short/medium/long term memory) ──────────
const DECAY_SHORT_HALF_LIFE_HOURS = 36;
const DECAY_MEDIUM_HALF_LIFE_HOURS = 168;
const DECAY_LONG_HALF_LIFE_HOURS = 720;
const DECAY_SHORT_WEIGHT = 0.45;
const DECAY_MEDIUM_WEIGHT = 0.35;
const DECAY_LONG_WEIGHT = 0.20;

// ── Feature Interaction Constants ───────────────────────────────────
const CROSS_FEATURE_HASH_BUCKETS = 2048;
const QUADRATIC_INTERACTION_SCALE = 0.72;
const CUBIC_INTERACTION_SCALE = 0.34;
const INTEREST_INTERACTION_DEPTH = 2;

// ── Bootstrap & Confidence ──────────────────────────────────────────
const DEFAULT_BOOTSTRAP_LOOKBACK_DAYS = 30;
const MIN_BOOTSTRAP_LOOKBACK_DAYS = 7;
const MAX_BOOTSTRAP_LOOKBACK_DAYS = 120;
const MIN_BOOTSTRAP_TOTAL_IMPRESSIONS = 100;
const MIN_BOOTSTRAP_CAMPAIGN_IMPRESSIONS = 20;
const DEFAULT_MODEL_DECAY_HALF_LIFE_HOURS = 120;
const DEFAULT_MODEL_MIN_CONFIDENCE_EVENTS = 30;
const DEFAULT_MODEL_UCB_ALPHA = 1.35;
const DEFAULT_MODEL_MIN_DECAY_STEP_MINUTES = 10;
const DEFAULT_MODEL_MAX_INTERESTS = 8;
const DEFAULT_MODEL_REFRESH_INTERVAL_SECONDS = 15;
const DEFAULT_MODEL_MIN_CTR = 0.0003;
const DEFAULT_MODEL_MAX_CTR = 0.28;
const EMPIRICAL_PRIOR_ALPHA = 2.2;
const EMPIRICAL_PRIOR_BETA = 48;

// ── Calibration ─────────────────────────────────────────────────────
const DEFAULT_CALIBRATION_LOOKBACK_HOURS = 24;
const DEFAULT_CALIBRATION_MIN_IMPRESSIONS = 80;
const DEFAULT_CALIBRATION_MIN_CAMPAIGN_IMPRESSIONS = 15;

// ── Anti-Stale & Aggressive Pruning ─────────────────────────────────
const STALE_WEIGHT_THRESHOLD = 5e-6;
const STALE_COUNTER_THRESHOLD = 0.005;
const MAX_WEIGHT_MAP_SIZE = 50000;

type NumericMap = Record<string, number>;

interface RealtimeModelState {
    version: number;
    bias: number;
    campaign_weights: NumericMap;
    category_weights: NumericMap;
    interest_weights: NumericMap;
    device_weights: NumericMap;
    platform_weights: NumericMap;
    category_pair_weights: NumericMap;
    interest_category_weights: NumericMap;
    // ── Advanced: Cross-Feature Interaction Maps ────────────────────
    cross_feature_weights: NumericMap;
    geo_weights: NumericMap;
    hour_weights: NumericMap;
    device_platform_weights: NumericMap;
    // ── Advanced: Per-Weight Momentum Velocity (SGD + Momentum) ────
    momentum_bias: number;
    momentum_campaign: NumericMap;
    momentum_category: NumericMap;
    momentum_interest: NumericMap;
    momentum_device: NumericMap;
    momentum_platform: NumericMap;
    // ── Advanced: AdaGrad Accumulator (Adaptive Learning Rates) ────
    adagrad_campaign: NumericMap;
    adagrad_category: NumericMap;
    adagrad_interest: NumericMap;
    // ── Counters & Metadata ─────────────────────────────────────────
    campaign_impressions: NumericMap;
    campaign_clicks: NumericMap;
    campaign_last_seen: NumericMap;
    events: number;
    positives: number;
    training_loss_ema: number;
    updated_at: string;
    last_decay_at: string;
}

type WeightedAccumulator = Record<string, { weightedSum: number; totalWeight: number }>;

export interface RealtimeModelContext {
    campaignId: string;
    campaignCategory: AdCategory;
    adUnitCategory: AdCategory;
    interests: string[];
    deviceTarget: DeviceTarget;
    platform: InventoryPlatform;
    creativeMode: CreativeMode;
}

export interface RealtimeModelScoreInput extends RealtimeModelContext {
    bidAmount: number;
}

export interface RealtimeModelSignal extends RealtimeModelContext {
    label: 0 | 1;
    ip?: string;
    userAgent?: string;
    dwellTimeMs?: number;
}

export interface RealtimeModelScore {
    score: number;
    predicted_ctr: number;
    trust_score: number;
    confidence: number;
    sample_size: number;
    exploration_bonus: number;
}

export type RealtimeModelScoreVariant = 'live' | 'shadow';

export interface RealtimeModelScoreOptions {
    variant?: RealtimeModelScoreVariant;
    ucbAlphaMultiplier?: number;
    empiricalBlendOffset?: number;
    bidLiftMultiplier?: number;
    scoreWeightMultiplier?: number;
    coldStartBoostMultiplier?: number;
}

export interface RealtimeModelTrainingOptions {
    /** Propagate local model failures to durable workers so they can retry. */
    strict?: boolean;
    learningRateMultiplier?: number;
}

export interface RealtimeModelCalibrationProfile {
    version: number;
    model_key: string;
    multiplier: number;
    bias_offset: number;
    empirical_blend_bonus: number;
    sample_size: number;
    campaign_sample_size: number;
    average_predicted_ctr: number;
    observed_ctr: number;
    mae: number;
    shadow_divergence_rate: number;
    updated_at: string;
    source: string;
}

export interface RealtimeModelDiagnostics {
    model_key: string;
    state_version: number;
    events: number;
    positives: number;
    empirical_ctr: number;
    bias: number;
    updated_at: string;
    last_decay_at: string;
    weight_counts: {
        campaign: number;
        category: number;
        interest: number;
        device: number;
        platform: number;
        category_pair: number;
        interest_category: number;
        total: number;
    };
    calibration: RealtimeModelCalibrationProfile;
    config: {
        bootstrap_lookback_days: number;
        model_decay_half_life_hours: number;
        model_min_confidence_events: number;
        model_ucb_alpha: number;
        model_refresh_interval_seconds: number;
        model_min_ctr: number;
        model_max_ctr: number;
    };
}

export interface RealtimeModelCalibrationSummary {
    source: string;
    looked_back_hours: number;
    impression_sample_size: number;
    click_sample_size: number;
    campaign_sample_size: number;
    shadow_divergence_rate: number;
    calibration: RealtimeModelCalibrationProfile;
    diagnostics: RealtimeModelDiagnostics;
    snapshot_id: string | null;
}

let inMemoryState: RealtimeModelState | null = null;
let inMemoryLoadedAtMs = 0;
let inMemoryCalibration: RealtimeModelCalibrationProfile | null = null;
let inMemoryCalibrationLoadedAtMs = 0;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function toFiniteInteger(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(String(value || '').trim(), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function toFiniteNumber(value: string | undefined, fallback: number): number {
    const parsed = Number.parseFloat(String(value || '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
}

const BOOTSTRAP_LOOKBACK_DAYS = (() => {
    const parsed = toFiniteInteger(
        process.env.AD_MODEL_BOOTSTRAP_LOOKBACK_DAYS,
        DEFAULT_BOOTSTRAP_LOOKBACK_DAYS
    );
    return Math.round(clamp(parsed, MIN_BOOTSTRAP_LOOKBACK_DAYS, MAX_BOOTSTRAP_LOOKBACK_DAYS));
})();

const MODEL_DECAY_HALF_LIFE_HOURS = clamp(
    toFiniteNumber(process.env.AD_MODEL_DECAY_HALF_LIFE_HOURS, DEFAULT_MODEL_DECAY_HALF_LIFE_HOURS),
    24,
    24 * 45
);
const MODEL_MIN_CONFIDENCE_EVENTS = clamp(
    toFiniteInteger(process.env.AD_MODEL_MIN_CONFIDENCE_EVENTS, DEFAULT_MODEL_MIN_CONFIDENCE_EVENTS),
    8,
    500
);
const MODEL_UCB_ALPHA = clamp(
    toFiniteNumber(process.env.AD_MODEL_UCB_ALPHA, DEFAULT_MODEL_UCB_ALPHA),
    0.1,
    4
);
const MODEL_MIN_DECAY_STEP_MINUTES = clamp(
    toFiniteInteger(
        process.env.AD_MODEL_MIN_DECAY_STEP_MINUTES,
        DEFAULT_MODEL_MIN_DECAY_STEP_MINUTES
    ),
    2,
    240
);
const MODEL_MAX_INTERESTS = clamp(
    toFiniteInteger(process.env.AD_MODEL_MAX_INTERESTS, DEFAULT_MODEL_MAX_INTERESTS),
    1,
    12
);
const MODEL_REFRESH_INTERVAL_SECONDS = clamp(
    toFiniteInteger(
        process.env.AD_MODEL_REFRESH_INTERVAL_SECONDS,
        DEFAULT_MODEL_REFRESH_INTERVAL_SECONDS
    ),
    5,
    600
);
const MODEL_MIN_CTR = clamp(
    toFiniteNumber(process.env.AD_MODEL_MIN_CTR, DEFAULT_MODEL_MIN_CTR),
    0.0001,
    0.05
);
const MODEL_MAX_CTR = clamp(
    toFiniteNumber(process.env.AD_MODEL_MAX_CTR, DEFAULT_MODEL_MAX_CTR),
    0.02,
    0.6
);

function sigmoid(value: number): number {
    if (value > 20) {
        return 1;
    }

    if (value < -20) {
        return 0;
    }

    return 1 / (1 + Math.exp(-value));
}

function normalizeInterest(value: string): string | null {
    const normalized = value.trim().toUpperCase();
    return /^[A-Z_]{2,30}$/.test(normalized) ? normalized : null;
}

function normalizeInterestList(values: string[]): string[] {
    return Array.from(
        new Set(values.map(normalizeInterest).filter((item): item is string => Boolean(item)))
    ).slice(0, MODEL_MAX_INTERESTS);
}

function readWeight(map: NumericMap, key: string): number {
    return Number.isFinite(map[key]) ? map[key] : 0;
}

function readCounter(map: NumericMap, key: string): number {
    const value = Number(map[key] || 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function upsertWeight(map: NumericMap, key: string, gradient: number, learningRate: number): void {
    const current = readWeight(map, key);
    const next = current + learningRate * (gradient - L2_REGULARIZATION * current);
    map[key] = clamp(next, -MAX_WEIGHT, MAX_WEIGHT);
}

function addWeightedValue(
    accumulator: WeightedAccumulator,
    key: string,
    value: number,
    weight: number
): void {
    if (!key || !Number.isFinite(value) || !Number.isFinite(weight) || weight <= 0) {
        return;
    }

    const current = accumulator[key] || { weightedSum: 0, totalWeight: 0 };
    current.weightedSum += value * weight;
    current.totalWeight += weight;
    accumulator[key] = current;
}

function applyWeightedAverage(
    source: WeightedAccumulator,
    target: NumericMap,
    weightMultiplier: number
): void {
    for (const [key, value] of Object.entries(source)) {
        if (!value.totalWeight) {
            continue;
        }

        const averaged = value.weightedSum / value.totalWeight;
        target[key] = clamp(averaged * weightMultiplier, -MAX_WEIGHT, MAX_WEIGHT);
    }
}

function sanitizeNumericMap(input: unknown): NumericMap {
    if (!input || typeof input !== 'object') {
        return {};
    }

    const source = input as Record<string, unknown>;
    const result: NumericMap = {};
    for (const [key, value] of Object.entries(source)) {
        if (!key) {
            continue;
        }

        const numeric = Number(value);
        if (!Number.isFinite(numeric)) {
            continue;
        }

        result[key] = numeric;
    }

    return result;
}

function pruneNearZeroWeights(map: NumericMap, threshold = STALE_WEIGHT_THRESHOLD): void {
    for (const [key, value] of Object.entries(map)) {
        if (!Number.isFinite(value) || Math.abs(value) < threshold) {
            delete map[key];
        }
    }
}

function pruneSmallCounters(map: NumericMap): void {
    for (const [key, value] of Object.entries(map)) {
        if (!Number.isFinite(value) || value <= STALE_COUNTER_THRESHOLD) {
            delete map[key];
        }
    }
}

function pruneMapToSizeLimit(map: NumericMap, maxSize: number): void {
    const keys = Object.keys(map);
    if (keys.length <= maxSize) {
        return;
    }
    const sorted = keys
        .map((k) => ({ key: k, absValue: Math.abs(map[k] || 0) }))
        .sort((a, b) => a.absValue - b.absValue);
    const removeCount = sorted.length - maxSize;
    for (let i = 0; i < removeCount; i += 1) {
        delete map[sorted[i].key];
    }
}

function crossFeatureHash(a: string, b: string): string {
    let hash = 0;
    const combined = `${a}|x|${b}`;
    for (let i = 0; i < combined.length; i += 1) {
        const char = combined.charCodeAt(i);
        hash = ((hash << 5) - hash + char) | 0;
    }
    return `xf_${Math.abs(hash) % CROSS_FEATURE_HASH_BUCKETS}`;
}

function tripleFeatureHash(a: string, b: string, c: string): string {
    let hash = 0;
    const combined = `${a}|x|${b}|x|${c}`;
    for (let i = 0; i < combined.length; i += 1) {
        const char = combined.charCodeAt(i);
        hash = ((hash << 5) - hash + char) | 0;
    }
    return `xf3_${Math.abs(hash) % CROSS_FEATURE_HASH_BUCKETS}`;
}

function clipGradient(gradient: number): number {
    if (gradient > GRADIENT_CLIP_THRESHOLD) {
        return GRADIENT_CLIP_THRESHOLD;
    }
    if (gradient < -GRADIENT_CLIP_THRESHOLD) {
        return -GRADIENT_CLIP_THRESHOLD;
    }
    return gradient;
}

function upsertWeightWithMomentum(
    weights: NumericMap,
    momentum: NumericMap,
    accumulators: NumericMap | null,
    key: string,
    rawGradient: number,
    baseLearningRate: number
): void {
    const gradient = clipGradient(rawGradient);
    const current = readWeight(weights, key);

    // L1 + L2 elastic net regularization
    const l2Reg = L2_REGULARIZATION * current;
    const l1Reg = L1_REGULARIZATION * Math.sign(current);
    const regGradient = gradient - l2Reg - l1Reg;

    // Momentum update: v = β * v_prev + (1-β) * gradient
    const prevVelocity = readWeight(momentum, key);
    const velocity = MOMENTUM_BETA * prevVelocity + (1 - MOMENTUM_BETA) * regGradient;
    momentum[key] = clamp(velocity, -MAX_WEIGHT, MAX_WEIGHT);

    // AdaGrad adaptive learning rate: lr = base_lr / sqrt(sum_of_squared_gradients)
    let adaptiveLr = baseLearningRate;
    if (accumulators) {
        const prevAccum = accumulators[key] || ADAGRAD_INITIAL_ACCUMULATOR;
        const newAccum = prevAccum + regGradient * regGradient;
        accumulators[key] = newAccum;
        adaptiveLr = baseLearningRate / (Math.sqrt(newAccum) + ADAGRAD_EPSILON);
    }

    const next = current + adaptiveLr * velocity;
    weights[key] = clamp(next, -MAX_WEIGHT, MAX_WEIGHT);
}

function defaultState(): RealtimeModelState {
    const now = new Date().toISOString();
    return {
        version: MODEL_STATE_VERSION,
        bias: -2.4,
        campaign_weights: {},
        category_weights: {},
        interest_weights: {},
        device_weights: {},
        platform_weights: {},
        category_pair_weights: {},
        interest_category_weights: {},
        cross_feature_weights: {},
        geo_weights: {},
        hour_weights: {},
        device_platform_weights: {},
        momentum_bias: 0,
        momentum_campaign: {},
        momentum_category: {},
        momentum_interest: {},
        momentum_device: {},
        momentum_platform: {},
        adagrad_campaign: {},
        adagrad_category: {},
        adagrad_interest: {},
        campaign_impressions: {},
        campaign_clicks: {},
        campaign_last_seen: {},
        events: 0,
        positives: 0,
        training_loss_ema: 0,
        updated_at: now,
        last_decay_at: now,
    };
}

function defaultCalibrationProfile(
    source = 'bootstrap'
): RealtimeModelCalibrationProfile {
    return {
        version: 1,
        model_key: MODEL_CACHE_KEY,
        multiplier: 1,
        bias_offset: 0,
        empirical_blend_bonus: 0,
        sample_size: 0,
        campaign_sample_size: 0,
        average_predicted_ctr: 0,
        observed_ctr: 0,
        mae: 0,
        shadow_divergence_rate: 0,
        updated_at: new Date().toISOString(),
        source,
    };
}

function migrateCalibrationProfile(input: unknown): RealtimeModelCalibrationProfile {
    const fallback = defaultCalibrationProfile();
    if (!input || typeof input !== 'object') {
        return fallback;
    }

    const source = input as Partial<RealtimeModelCalibrationProfile>;
    const updatedAt =
        typeof source.updated_at === 'string' && source.updated_at.trim().length > 0
            ? source.updated_at
            : fallback.updated_at;
    const safeNumber = (value: unknown, fallbackValue: number) => {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? numeric : fallbackValue;
    };

    return {
        version: 1,
        model_key:
            typeof source.model_key === 'string' && source.model_key.trim().length > 0
                ? source.model_key
                : MODEL_CACHE_KEY,
        multiplier: clamp(safeNumber(source.multiplier, 1), 0.6, 1.5),
        bias_offset: clamp(safeNumber(source.bias_offset, 0), -1.4, 1.4),
        empirical_blend_bonus: clamp(safeNumber(source.empirical_blend_bonus, 0), 0, 0.24),
        sample_size: Math.max(safeNumber(source.sample_size, 0), 0),
        campaign_sample_size: Math.max(safeNumber(source.campaign_sample_size, 0), 0),
        average_predicted_ctr: clamp(safeNumber(source.average_predicted_ctr, 0), 0, 1),
        observed_ctr: clamp(safeNumber(source.observed_ctr, 0), 0, 1),
        mae: Math.max(safeNumber(source.mae, 0), 0),
        shadow_divergence_rate: clamp(safeNumber(source.shadow_divergence_rate, 0), 0, 1),
        updated_at: updatedAt,
        source:
            typeof source.source === 'string' && source.source.trim().length > 0
                ? source.source
                : fallback.source,
    };
}

function logit(probability: number): number {
    const bounded = clamp(probability, 1e-6, 1 - 1e-6);
    return Math.log(bounded / (1 - bounded));
}

function countWeights(state: RealtimeModelState) {
    const campaign = Object.keys(state.campaign_weights).length;
    const category = Object.keys(state.category_weights).length;
    const interest = Object.keys(state.interest_weights).length;
    const device = Object.keys(state.device_weights).length;
    const platform = Object.keys(state.platform_weights).length;
    const categoryPair = Object.keys(state.category_pair_weights).length;
    const interestCategory = Object.keys(state.interest_category_weights).length;
    const crossFeature = Object.keys(state.cross_feature_weights).length;
    const geo = Object.keys(state.geo_weights).length;
    const hour = Object.keys(state.hour_weights).length;
    const devicePlatform = Object.keys(state.device_platform_weights).length;

    return {
        campaign,
        category,
        interest,
        device,
        platform,
        category_pair: categoryPair,
        interest_category: interestCategory,
        cross_feature: crossFeature,
        geo,
        hour,
        device_platform: devicePlatform,
        total:
            campaign + category + interest + device + platform + categoryPair +
            interestCategory + crossFeature + geo + hour + devicePlatform,
    };
}

function migrateState(input: unknown): RealtimeModelState {
    const fallback = defaultState();
    if (!input || typeof input !== 'object') {
        return fallback;
    }

    const source = input as Partial<RealtimeModelState>;
    const updatedAt =
        typeof source.updated_at === 'string' && source.updated_at.trim().length > 0
            ? source.updated_at
            : fallback.updated_at;
    const lastDecayAt =
        typeof source.last_decay_at === 'string' && source.last_decay_at.trim().length > 0
            ? source.last_decay_at
            : updatedAt;

    return {
        version: MODEL_STATE_VERSION,
        bias: Number.isFinite(Number(source.bias)) ? Number(source.bias) : fallback.bias,
        campaign_weights: sanitizeNumericMap(source.campaign_weights),
        category_weights: sanitizeNumericMap(source.category_weights),
        interest_weights: sanitizeNumericMap(source.interest_weights),
        device_weights: sanitizeNumericMap(source.device_weights),
        platform_weights: sanitizeNumericMap(source.platform_weights),
        category_pair_weights: sanitizeNumericMap(source.category_pair_weights),
        interest_category_weights: sanitizeNumericMap(source.interest_category_weights),
        cross_feature_weights: sanitizeNumericMap(source.cross_feature_weights),
        geo_weights: sanitizeNumericMap(source.geo_weights),
        hour_weights: sanitizeNumericMap(source.hour_weights),
        device_platform_weights: sanitizeNumericMap(source.device_platform_weights),
        momentum_bias: Number.isFinite(Number(source.momentum_bias)) ? Number(source.momentum_bias) : 0,
        momentum_campaign: sanitizeNumericMap(source.momentum_campaign),
        momentum_category: sanitizeNumericMap(source.momentum_category),
        momentum_interest: sanitizeNumericMap(source.momentum_interest),
        momentum_device: sanitizeNumericMap(source.momentum_device),
        momentum_platform: sanitizeNumericMap(source.momentum_platform),
        adagrad_campaign: sanitizeNumericMap(source.adagrad_campaign),
        adagrad_category: sanitizeNumericMap(source.adagrad_category),
        adagrad_interest: sanitizeNumericMap(source.adagrad_interest),
        campaign_impressions: sanitizeNumericMap(source.campaign_impressions),
        campaign_clicks: sanitizeNumericMap(source.campaign_clicks),
        campaign_last_seen: sanitizeNumericMap(source.campaign_last_seen),
        events: Number.isFinite(Number(source.events)) ? Math.max(Number(source.events), 0) : 0,
        positives: Number.isFinite(Number(source.positives))
            ? Math.max(Number(source.positives), 0)
            : 0,
        training_loss_ema: Number.isFinite(Number(source.training_loss_ema))
            ? Number(source.training_loss_ema)
            : 0,
        updated_at: updatedAt,
        last_decay_at: lastDecayAt,
    };
}

function categoryPairKey(campaignCategory: AdCategory, adUnitCategory: AdCategory): string {
    return `${campaignCategory}|${adUnitCategory}`;
}

function interestCategoryKey(interest: string, campaignCategory: AdCategory): string {
    return `${interest}|${campaignCategory}`;
}

function campaignHistory(state: RealtimeModelState, campaignId: string): {
    impressions: number;
    clicks: number;
} {
    return {
        impressions: readCounter(state.campaign_impressions, campaignId),
        clicks: readCounter(state.campaign_clicks, campaignId),
    };
}

function confidenceFromImpressions(impressions: number): number {
    const normalized = Math.max(0, impressions);
    const ratio =
        Math.log1p(normalized) / Math.log1p(Math.max(MODEL_MIN_CONFIDENCE_EVENTS, 1));
    return clamp(ratio, 0, 1);
}

function empiricalCtrFromHistory(clicks: number, impressions: number): number {
    const alpha = EMPIRICAL_PRIOR_ALPHA + Math.max(0, clicks);
    const beta = EMPIRICAL_PRIOR_BETA + Math.max(0, impressions - clicks);
    const ctr = alpha / Math.max(alpha + beta, 1);
    return clamp(ctr, MODEL_MIN_CTR, MODEL_MAX_CTR);
}

function applyDecayToWeights(map: NumericMap, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor >= 1) {
        return;
    }

    for (const key of Object.keys(map)) {
        map[key] *= factor;
    }
    pruneNearZeroWeights(map);
}

function applyDecayToCounters(map: NumericMap, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor >= 1) {
        return;
    }

    for (const key of Object.keys(map)) {
        map[key] *= factor;
    }
    pruneSmallCounters(map);
}

function applyTimeDecay(state: RealtimeModelState, nowMs = Date.now()): boolean {
    const sourceDate = Date.parse(state.last_decay_at || state.updated_at || '');
    if (!Number.isFinite(sourceDate)) {
        state.last_decay_at = new Date(nowMs).toISOString();
        return true;
    }

    const elapsedMs = nowMs - sourceDate;
    if (elapsedMs < MODEL_MIN_DECAY_STEP_MINUTES * 60 * 1000) {
        return false;
    }

    const elapsedHours = elapsedMs / (60 * 60 * 1000);

    // Multi-resolution decay: blend short, medium, and long-term decay factors
    const shortFactor = Math.pow(0.5, elapsedHours / DECAY_SHORT_HALF_LIFE_HOURS);
    const mediumFactor = Math.pow(0.5, elapsedHours / DECAY_MEDIUM_HALF_LIFE_HOURS);
    const longFactor = Math.pow(0.5, elapsedHours / DECAY_LONG_HALF_LIFE_HOURS);
    const weightFactor = DECAY_SHORT_WEIGHT * shortFactor +
        DECAY_MEDIUM_WEIGHT * mediumFactor +
        DECAY_LONG_WEIGHT * longFactor;
    const counterFactor = Math.pow(0.5, elapsedHours / (DECAY_MEDIUM_HALF_LIFE_HOURS * 2.4));

    if (!Number.isFinite(weightFactor) || weightFactor <= 0 || weightFactor >= 1) {
        state.last_decay_at = new Date(nowMs).toISOString();
        return false;
    }

    // Decay all weight maps with blended factor
    state.bias = clamp(state.bias * weightFactor, -MAX_WEIGHT, MAX_WEIGHT);
    applyDecayToWeights(state.campaign_weights, weightFactor);
    applyDecayToWeights(state.category_weights, weightFactor);
    applyDecayToWeights(state.interest_weights, weightFactor);
    applyDecayToWeights(state.device_weights, weightFactor);
    applyDecayToWeights(state.platform_weights, weightFactor);
    applyDecayToWeights(state.category_pair_weights, weightFactor);
    applyDecayToWeights(state.interest_category_weights, weightFactor);
    applyDecayToWeights(state.cross_feature_weights, weightFactor);
    applyDecayToWeights(state.geo_weights, weightFactor);
    applyDecayToWeights(state.hour_weights, weightFactor);
    applyDecayToWeights(state.device_platform_weights, weightFactor);

    // Decay momentum with medium-term factor (preserves trend direction)
    state.momentum_bias = clamp(state.momentum_bias * mediumFactor, -MAX_WEIGHT, MAX_WEIGHT);
    applyDecayToWeights(state.momentum_campaign, mediumFactor);
    applyDecayToWeights(state.momentum_category, mediumFactor);
    applyDecayToWeights(state.momentum_interest, mediumFactor);
    applyDecayToWeights(state.momentum_device, mediumFactor);
    applyDecayToWeights(state.momentum_platform, mediumFactor);

    // Decay counters
    applyDecayToCounters(state.campaign_impressions, counterFactor);
    applyDecayToCounters(state.campaign_clicks, counterFactor);
    state.events = Math.max(state.events * counterFactor, 0);
    state.positives = Math.max(state.positives * counterFactor, 0);

    // Aggressive pruning to prevent unbounded growth
    pruneMapToSizeLimit(state.campaign_weights, MAX_WEIGHT_MAP_SIZE);
    pruneMapToSizeLimit(state.cross_feature_weights, CROSS_FEATURE_HASH_BUCKETS);
    pruneMapToSizeLimit(state.interest_category_weights, MAX_WEIGHT_MAP_SIZE);

    state.last_decay_at = new Date(nowMs).toISOString();
    return true;
}

async function bootstrapModelStateFromHistory(): Promise<RealtimeModelState> {
    const state = defaultState();
    try {
        const since = new Date(Date.now() - BOOTSTRAP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
        const [impressionRows, clickRows] = await Promise.all([
            prisma.impression.groupBy({
                by: ['campaign_id'],
                where: { created_at: { gte: since } },
                _count: { _all: true },
            }),
            prisma.click.groupBy({
                by: ['campaign_id'],
                where: { created_at: { gte: since } },
                _count: { _all: true },
            }),
        ]);

        if (impressionRows.length === 0) {
            return state;
        }

        const impressionMap = new Map<string, number>(
            impressionRows.map((row) => [row.campaign_id, row._count._all])
        );
        const clickMap = new Map<string, number>(
            clickRows.map((row) => [row.campaign_id, row._count._all])
        );
        const campaignIds = Array.from(impressionMap.keys());
        if (campaignIds.length === 0) {
            return state;
        }

        const campaigns = await prisma.campaign.findMany({
            where: {
                id: { in: campaignIds },
            },
            select: {
                id: true,
                category: true,
                platform: true,
                device_target: true,
            },
        });
        const campaignMap = new Map(campaigns.map((campaign) => [campaign.id, campaign]));

        let totalImpressions = 0;
        let totalClicks = 0;
        for (const campaignId of campaignIds) {
            const impressions = impressionMap.get(campaignId) || 0;
            const clicks = clickMap.get(campaignId) || 0;
            totalImpressions += impressions;
            totalClicks += clicks;
            state.campaign_impressions[campaignId] = impressions;
            state.campaign_clicks[campaignId] = clicks;
        }

        if (totalImpressions < MIN_BOOTSTRAP_TOTAL_IMPRESSIONS) {
            return state;
        }

        const globalCtr = clamp(totalClicks / Math.max(totalImpressions, 1), MODEL_MIN_CTR, MODEL_MAX_CTR);
        const categoryAccumulator: WeightedAccumulator = {};
        const deviceAccumulator: WeightedAccumulator = {};
        const platformAccumulator: WeightedAccumulator = {};

        for (const campaignId of campaignIds) {
            const campaign = campaignMap.get(campaignId);
            if (!campaign) {
                continue;
            }

            const impressions = impressionMap.get(campaignId) || 0;
            if (impressions < MIN_BOOTSTRAP_CAMPAIGN_IMPRESSIONS) {
                continue;
            }

            const clicks = clickMap.get(campaignId) || 0;
            const campaignCtr = clicks / impressions;
            const performanceDelta = clamp((campaignCtr - globalCtr) * 10, -2.4, 2.4);
            state.campaign_weights[campaignId] = performanceDelta;

            addWeightedValue(categoryAccumulator, campaign.category, performanceDelta, impressions);
            addWeightedValue(deviceAccumulator, campaign.device_target, performanceDelta, impressions);
            addWeightedValue(platformAccumulator, campaign.platform, performanceDelta, impressions);
        }

        applyWeightedAverage(categoryAccumulator, state.category_weights, 0.85);
        applyWeightedAverage(deviceAccumulator, state.device_weights, 0.7);
        applyWeightedAverage(platformAccumulator, state.platform_weights, 0.7);

        const safeNegativeTail = Math.max(1 - globalCtr, 0.0001);
        state.bias = clamp(Math.log(globalCtr / safeNegativeTail), -4.2, -0.2);
        state.events = totalImpressions;
        state.positives = totalClicks;
        const now = new Date().toISOString();
        state.updated_at = now;
        state.last_decay_at = now;
        return state;
    } catch {
        return state;
    }
}

async function loadModelState(): Promise<RealtimeModelState> {
    const now = Date.now();
    if (inMemoryState && now - inMemoryLoadedAtMs < MODEL_REFRESH_INTERVAL_SECONDS * 1000) {
        return inMemoryState;
    }

    const cached = await getCache<RealtimeModelState>(MODEL_CACHE_KEY);
    if (cached) {
        const migrated = migrateState(cached);
        inMemoryState = migrated;
        inMemoryLoadedAtMs = now;
        return migrated;
    }

    if (inMemoryState) {
        return inMemoryState;
    }

    const created = await bootstrapModelStateFromHistory();
    inMemoryState = created;
    inMemoryLoadedAtMs = now;
    // Training initializes shared state through compare-and-set.
    return created;
}

async function persistModelState(state: RealtimeModelState): Promise<void> {
    state.version = MODEL_STATE_VERSION;
    state.updated_at = new Date().toISOString();
    if (!state.last_decay_at) {
        state.last_decay_at = state.updated_at;
    }
    inMemoryState = state;
    inMemoryLoadedAtMs = Date.now();
    // Local fallback must not overwrite shared state when Redis reconnects.
}

async function loadCalibrationProfile(): Promise<RealtimeModelCalibrationProfile> {
    const now = Date.now();
    if (
        inMemoryCalibration &&
        now - inMemoryCalibrationLoadedAtMs < MODEL_REFRESH_INTERVAL_SECONDS * 1000
    ) {
        return inMemoryCalibration;
    }

    const cached = await getCache<RealtimeModelCalibrationProfile>(MODEL_CALIBRATION_KEY);
    if (cached) {
        const migrated = migrateCalibrationProfile(cached);
        inMemoryCalibration = migrated;
        inMemoryCalibrationLoadedAtMs = now;
        return migrated;
    }

    if (inMemoryCalibration) {
        return inMemoryCalibration;
    }

    const fallback = defaultCalibrationProfile('bootstrap');
    inMemoryCalibration = fallback;
    inMemoryCalibrationLoadedAtMs = now;
    await setCache(MODEL_CALIBRATION_KEY, fallback, MODEL_CALIBRATION_TTL_SECONDS);
    return fallback;
}

async function persistCalibrationProfile(
    profile: RealtimeModelCalibrationProfile
): Promise<RealtimeModelCalibrationProfile> {
    const next = migrateCalibrationProfile({
        ...profile,
        updated_at: new Date().toISOString(),
    });
    inMemoryCalibration = next;
    inMemoryCalibrationLoadedAtMs = Date.now();
    await setCache(MODEL_CALIBRATION_KEY, next, MODEL_CALIBRATION_TTL_SECONDS);
    return next;
}

function applyCalibrationToCtr(
    ctr: number,
    calibration: RealtimeModelCalibrationProfile
): number {
    const shifted = sigmoid(logit(ctr) + calibration.bias_offset);
    const scaled = shifted * calibration.multiplier;
    return clamp(scaled, MODEL_MIN_CTR, MODEL_MAX_CTR);
}

function getModelPrediction(state: RealtimeModelState, context: RealtimeModelContext): number {
    let linear = state.bias;

    // ── Primary Feature Weights ─────────────────────────────────────
    linear += readWeight(state.campaign_weights, context.campaignId);
    linear += readWeight(state.category_weights, context.campaignCategory);
    linear += readWeight(state.device_weights, context.deviceTarget);
    linear += readWeight(state.platform_weights, context.platform);
    linear += readWeight(
        state.category_pair_weights,
        categoryPairKey(context.campaignCategory, context.adUnitCategory)
    ) * 0.88;

    // ── Device × Platform Joint Feature ─────────────────────────────
    const dpKey = `${context.deviceTarget}|${context.platform}`;
    linear += readWeight(state.device_platform_weights, dpKey) * 0.65;

    // ── Category Match Bonus ────────────────────────────────────────
    if (context.campaignCategory === context.adUnitCategory) {
        linear += 0.34;
    }

    if (context.creativeMode === CREATIVE_MODE_IMAGE_ONLY) {
        linear += 0.06;
    }

    // ── Interest Features with Deep Interactions ────────────────────
    const interests = normalizeInterestList(context.interests);
    for (const interest of interests) {
        linear += readWeight(state.interest_weights, interest) * 0.62;
        linear +=
            readWeight(
                state.interest_category_weights,
                interestCategoryKey(interest, context.campaignCategory)
            ) * 0.38;
    }

    // ── Interest × Interest Cross-Features (pairwise) ───────────────
    if (interests.length >= INTEREST_INTERACTION_DEPTH) {
        for (let i = 0; i < Math.min(interests.length, 4); i += 1) {
            for (let j = i + 1; j < Math.min(interests.length, 4); j += 1) {
                const xfKey = crossFeatureHash(interests[i], interests[j]);
                linear += readWeight(state.cross_feature_weights, xfKey) * 0.24;
            }
        }
    }

    // ── Quadratic Feature Interactions ───────────────────────────────
    // campaign × category
    const qCampaignCat = crossFeatureHash(context.campaignId, context.campaignCategory);
    linear += readWeight(state.cross_feature_weights, qCampaignCat) * QUADRATIC_INTERACTION_SCALE;

    // device × campaign
    const qDeviceCampaign = crossFeatureHash(context.deviceTarget, context.campaignId);
    linear += readWeight(state.cross_feature_weights, qDeviceCampaign) * QUADRATIC_INTERACTION_SCALE * 0.6;

    // category × platform
    const qCatPlat = crossFeatureHash(context.campaignCategory, context.platform);
    linear += readWeight(state.cross_feature_weights, qCatPlat) * QUADRATIC_INTERACTION_SCALE * 0.55;

    // ── Cubic Feature Interactions ───────────────────────────────────
    const cubicKey = tripleFeatureHash(context.campaignId, context.campaignCategory, context.platform);
    linear += readWeight(state.cross_feature_weights, cubicKey) * CUBIC_INTERACTION_SCALE;

    // ── Time-of-Day Pattern ─────────────────────────────────────────
    const currentHour = new Date().getUTCHours();
    const hourBucket = `h_${Math.floor(currentHour / 4)}`;
    linear += readWeight(state.hour_weights, hourBucket) * 0.28;

    return clamp(sigmoid(linear), MODEL_MIN_CTR, MODEL_MAX_CTR);
}

function updateModelState(
    state: RealtimeModelState,
    signal: RealtimeModelSignal,
    learningRateMultiplier = 1
): void {
    const prediction = getModelPrediction(state, signal);
    const error = signal.label - prediction;
    const classWeight = signal.label === 1 ? POSITIVE_WEIGHT : NEGATIVE_WEIGHT;
    const history = campaignHistory(state, signal.campaignId);
    const confidence = confidenceFromImpressions(history.impressions);

    // Aggressive adaptive schedule: faster learning early, slower when converged
    const adaptive = 1 / Math.sqrt(1 + state.events / 1800);
    const coldStartBoost = history.impressions < MODEL_MIN_CONFIDENCE_EVENTS ? 1.35 : 1;
    const reliabilityDampener = clamp(1 - confidence * 0.28, 0.62, 1.08);
    const replayMultiplier = clamp(
        Number.isFinite(Number(learningRateMultiplier)) ? Number(learningRateMultiplier) : 1,
        0.05,
        3
    );

    // Surprise-based learning: learn more from unexpected outcomes
    const surpriseFactor = clamp(1 + Math.abs(error) * 0.8, 1, 2.2);

    const learningRate =
        BASE_LEARNING_RATE *
        classWeight *
        adaptive *
        coldStartBoost *
        reliabilityDampener *
        replayMultiplier *
        surpriseFactor;

    // ── Bias update with momentum ───────────────────────────────────
    const biasGrad = clipGradient(error);
    const biasVelocity = MOMENTUM_BETA * state.momentum_bias + (1 - MOMENTUM_BETA) * biasGrad;
    state.momentum_bias = clamp(biasVelocity, -MAX_WEIGHT, MAX_WEIGHT);
    state.bias = clamp(state.bias + learningRate * biasVelocity, -MAX_WEIGHT, MAX_WEIGHT);

    // ── Primary features with momentum + AdaGrad ────────────────────
    upsertWeightWithMomentum(
        state.campaign_weights, state.momentum_campaign, state.adagrad_campaign,
        signal.campaignId, error, learningRate
    );
    upsertWeightWithMomentum(
        state.category_weights, state.momentum_category, state.adagrad_category,
        signal.campaignCategory, error, learningRate
    );
    upsertWeightWithMomentum(
        state.device_weights, state.momentum_device, null,
        signal.deviceTarget, error * 0.9, learningRate
    );
    upsertWeightWithMomentum(
        state.platform_weights, state.momentum_platform, null,
        signal.platform, error * 0.9, learningRate
    );

    // ── Category pair ───────────────────────────────────────────────
    upsertWeight(
        state.category_pair_weights,
        categoryPairKey(signal.campaignCategory, signal.adUnitCategory),
        error * 0.95,
        learningRate
    );

    // ── Device × Platform joint feature ─────────────────────────────
    const dpKey = `${signal.deviceTarget}|${signal.platform}`;
    upsertWeight(state.device_platform_weights, dpKey, error * 0.65, learningRate);

    // ── Interest features with momentum + AdaGrad ───────────────────
    const interests = normalizeInterestList(signal.interests);
    for (const interest of interests) {
        upsertWeightWithMomentum(
            state.interest_weights, state.momentum_interest, state.adagrad_interest,
            interest, error * 0.72, learningRate
        );
        upsertWeight(
            state.interest_category_weights,
            interestCategoryKey(interest, signal.campaignCategory),
            error * 0.55,
            learningRate
        );
    }

    // ── Interest × Interest cross-feature training ──────────────────
    if (interests.length >= INTEREST_INTERACTION_DEPTH) {
        for (let i = 0; i < Math.min(interests.length, 4); i += 1) {
            for (let j = i + 1; j < Math.min(interests.length, 4); j += 1) {
                const xfKey = crossFeatureHash(interests[i], interests[j]);
                upsertWeight(state.cross_feature_weights, xfKey, error * 0.28, learningRate * 0.7);
            }
        }
    }

    // ── Quadratic cross-feature training ────────────────────────────
    const qCampaignCat = crossFeatureHash(signal.campaignId, signal.campaignCategory);
    upsertWeight(state.cross_feature_weights, qCampaignCat, error * QUADRATIC_INTERACTION_SCALE, learningRate * 0.65);

    const qDeviceCampaign = crossFeatureHash(signal.deviceTarget, signal.campaignId);
    upsertWeight(state.cross_feature_weights, qDeviceCampaign, error * QUADRATIC_INTERACTION_SCALE * 0.6, learningRate * 0.5);

    const qCatPlat = crossFeatureHash(signal.campaignCategory, signal.platform);
    upsertWeight(state.cross_feature_weights, qCatPlat, error * QUADRATIC_INTERACTION_SCALE * 0.55, learningRate * 0.5);

    // ── Cubic cross-feature training ────────────────────────────────
    const cubicKey = tripleFeatureHash(signal.campaignId, signal.campaignCategory, signal.platform);
    upsertWeight(state.cross_feature_weights, cubicKey, error * CUBIC_INTERACTION_SCALE, learningRate * 0.4);

    // ── Time-of-day pattern training ────────────────────────────────
    const currentHour = new Date().getUTCHours();
    const hourBucket = `h_${Math.floor(currentHour / 4)}`;
    upsertWeight(state.hour_weights, hourBucket, error * 0.3, learningRate * 0.5);

    // ── Update counters & metadata ──────────────────────────────────
    state.campaign_impressions[signal.campaignId] = history.impressions + 1;
    state.campaign_last_seen[signal.campaignId] = Date.now();
    if (signal.label === 1) {
        state.campaign_clicks[signal.campaignId] = history.clicks + 1;
    } else if (!Number.isFinite(state.campaign_clicks[signal.campaignId])) {
        state.campaign_clicks[signal.campaignId] = history.clicks;
    }

    state.events += 1;
    if (signal.label === 1) {
        state.positives += 1;
    }

    // ── Training loss EMA for model health monitoring ────────────────
    const loss = -( signal.label * Math.log(Math.max(prediction, 1e-7)) +
        (1 - signal.label) * Math.log(Math.max(1 - prediction, 1e-7)) );
    state.training_loss_ema = state.training_loss_ema * 0.995 + loss * 0.005;
}

// Reuse connections across requests so RTB traffic does not create a pool per auction.
const aiDispatcher = new Agent({
    keepAliveTimeout: 10000,
    keepAliveMaxTimeout: 15000,
    connections: 500,
});

// An explicitly empty URL disables the optional engine in production deployments.
function getAiEngineUrl(): string {
    return process.env.AI_ENGINE_URL === undefined
        ? 'http://127.0.0.1:8100'
        : (process.env.AI_ENGINE_URL || '').trim().replace(/\/+$/, '');
}

export async function scoreCampaignBatch(
    inputs: RealtimeModelScoreInput[],
    options?: RealtimeModelScoreOptions
): Promise<Record<string, RealtimeModelScore>> {
    if (inputs.length === 0) {
        return {};
    }

    const variant = options?.variant || 'live';
    const ucbAlphaMultiplier = clamp(Number(options?.ucbAlphaMultiplier ?? 1), 0.25, 4);

    // Simple Circuit Breaker state
    const circuit = globalThis.__zynclickCircuit || { failures: 0, lastFailure: 0 };
    globalThis.__zynclickCircuit = circuit;

    const aiEngineUrl = getAiEngineUrl();
    if (aiEngineUrl && (circuit.failures < 5 || (Date.now() - circuit.lastFailure > 10000))) {
        try {
            const response = await fetch(`${aiEngineUrl}/api/ai/score`, {
                method: 'POST',
                dispatcher: aiDispatcher,
                headers: { 'Content-Type': 'application/json',
                ...(process.env.AI_INTERNAL_API_KEY?.trim() ? { 'X-ZynClick-Internal-Key': process.env.AI_INTERNAL_API_KEY.trim() } : {}) },
                body: JSON.stringify({
                inputs: inputs.map(input => ({
                    campaign_id: input.campaignId,
                    campaign_category: input.campaignCategory,
                    ad_unit_category: input.adUnitCategory,
                    device_target: input.deviceTarget,
                    platform: input.platform,
                    creative_mode: input.creativeMode,
                    interests: input.interests,
                    bid_amount: input.bidAmount
                })),
                variant,
                ucb_alpha_multiplier: ucbAlphaMultiplier,
                empirical_blend_offset: options?.empiricalBlendOffset ?? 0,
                bid_lift_multiplier: options?.bidLiftMultiplier ?? 1,
                score_weight_multiplier: options?.scoreWeightMultiplier ?? 1,
                cold_start_multiplier: options?.coldStartBoostMultiplier ?? 1
            }),
            signal: AbortSignal.timeout(100), // Max 100ms latency for real-time ads
        });

        if (response.ok) {
            const data = await response.json();
            if (data.scores && Object.keys(data.scores).length > 0) {
                // Map DeepCTR results back to RealtimeModelScore format
                const result: Record<string, RealtimeModelScore> = {};
                for (const input of inputs) {
                    const pyScore = data.scores[input.campaignId];
                    if (pyScore && [pyScore.score, pyScore.p_click, pyScore.ucb_bonus].every(Number.isFinite)
                        && pyScore.p_click >= 0 && pyScore.p_click <= 1) {
                        result[input.campaignId] = {
                            score: Number.parseFloat(Number(pyScore.score).toFixed(4)),
                            predicted_ctr: Number.parseFloat(Number(pyScore.p_click).toFixed(6)),
                            trust_score: Number.isFinite(pyScore.trust_score) ? pyScore.trust_score : 1,
                            confidence: Number.isFinite(pyScore.confidence) ? pyScore.confidence : 0,
                            sample_size: Number.isFinite(pyScore.sample_size) ? pyScore.sample_size : 0,
                            exploration_bonus: Number.parseFloat(Number(pyScore.ucb_bonus).toFixed(5)),
                        };
                    }
                }
                // If we got valid results, return them immediately!
                if (Object.keys(result).length === new Set(inputs.map(input => input.campaignId)).size) {
                    circuit.failures = 0;
                    return result;
                }
            }
            throw new Error('AI engine returned an incomplete or invalid score batch');
        } else {
            circuit.failures += 1;
            circuit.lastFailure = Date.now();
        }
    } catch {
        // Circuit breaker trip
        circuit.failures += 1;
        circuit.lastFailure = Date.now();
    }
    }

    // ── FALLBACK: Legacy TypeScript Implementation ──
    const [modelState, calibration] = await Promise.all([
        loadModelState(),
        loadCalibrationProfile(),
    ]);
    applyTimeDecay(modelState);
    const result: Record<string, RealtimeModelScore> = {};
    const totalEvents = Math.max(modelState.events, 1);
    const empiricalBlendOffset = Number(options?.empiricalBlendOffset || 0);
    const ucbAlpha = MODEL_UCB_ALPHA * ucbAlphaMultiplier;
    const bidLiftMultiplier = clamp(Number(options?.bidLiftMultiplier || 1), 0.5, 1.5);
    const scoreWeightMultiplier = clamp(Number(options?.scoreWeightMultiplier || 1), 0.5, 1.6);
    const coldStartBoostMultiplier = clamp(
        Number(options?.coldStartBoostMultiplier || 1),
        0.25,
        2
    );

    for (const input of inputs) {
        const predictedCtr = getModelPrediction(modelState, input);
        const history = campaignHistory(modelState, input.campaignId);
        const confidence = confidenceFromImpressions(history.impressions);
        const empiricalCtr = empiricalCtrFromHistory(history.clicks, history.impressions);
        const empiricalBlendWeight = clamp(
            0.18 +
                confidence * 0.62 +
                calibration.empirical_blend_bonus +
                empiricalBlendOffset,
            0.08,
            0.96
        );
        const baseCalibratedCtr = clamp(
            predictedCtr * (1 - empiricalBlendWeight) + empiricalCtr * empiricalBlendWeight,
            MODEL_MIN_CTR,
            MODEL_MAX_CTR
        );
        const calibratedCtr = applyCalibrationToCtr(baseCalibratedCtr, calibration);

        const explorationBonus =
            ucbAlpha *
            Math.sqrt(Math.log(totalEvents + 2) / Math.max(history.impressions + 1, 1));
        const bidLift = clamp(
            (Math.log1p(Math.max(input.bidAmount, 0)) / Math.log(151)) * bidLiftMultiplier,
            0.35,
            1.8
        );
        const coldStartBoost = history.impressions < 4 ? 18 * coldStartBoostMultiplier : 0;
        const relevance =
            (calibratedCtr * 1250 + explorationBonus * 120 + coldStartBoost) *
            bidLift *
            scoreWeightMultiplier;
        const trustScore = clamp(
            calibratedCtr * 100 * 0.68 +
                confidence * 32 +
                (history.impressions >= MODEL_MIN_CONFIDENCE_EVENTS ? 10 : 0) +
                (variant === 'shadow' ? 1.5 : 0),
            1,
            100
        );

        result[input.campaignId] = {
            score: Number.parseFloat(relevance.toFixed(4)),
            predicted_ctr: Number.parseFloat(calibratedCtr.toFixed(6)),
            trust_score: Number.parseFloat(trustScore.toFixed(2)),
            confidence: Number.parseFloat(confidence.toFixed(4)),
            sample_size: Number.parseFloat(history.impressions.toFixed(2)),
            exploration_bonus: Number.parseFloat(explorationBonus.toFixed(5)),
        };
    }

    return result;
}

function notifyAiEngine(signal: RealtimeModelSignal, options?: RealtimeModelTrainingOptions): void {
        const aiEngineUrl = getAiEngineUrl();
        if (!aiEngineUrl) return;
        void fetch(`${aiEngineUrl}/api/ai/train`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json',
                ...(process.env.AI_INTERNAL_API_KEY?.trim() ? { 'X-ZynClick-Internal-Key': process.env.AI_INTERNAL_API_KEY.trim() } : {}) },
            body: JSON.stringify({
                campaign_id: signal.campaignId,
                campaign_category: signal.campaignCategory,
                ad_unit_category: signal.adUnitCategory,
                device_target: signal.deviceTarget,
                platform: signal.platform,
                creative_mode: signal.creativeMode,
                interests: signal.interests,
                label: signal.label,
                lr_multiplier: options?.learningRateMultiplier ?? 1,
                baseline_already_applied: true,
                dwell_time_ms: signal.dwellTimeMs || 1500,
                user_agent: signal.userAgent || "user",
                ip: signal.ip || "unknown"
            }),
            signal: AbortSignal.timeout(200), // Fire and forget with low timeout
        }).catch(() => { /* The local model remains available when the AI engine is offline. */ });
}

export async function trainRealtimeModel(
    signal: RealtimeModelSignal,
    options?: RealtimeModelTrainingOptions
): Promise<void> {
    try {

        // ── FALLBACK & REDUNDANCY: Train Legacy TS Model ──
        if (redis.status === 'ready') {
            // Compare-and-set prevents concurrent replicas from overwriting each other's updates.
            const compareAndSet = `
local current = redis.call('GET', KEYS[1]) or ''
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;
            for (let attempt = 0; attempt < 5; attempt += 1) {
                const raw = await redis.get(MODEL_CACHE_KEY);
                const state = raw ? migrateState(JSON.parse(raw) as RealtimeModelState)
                    : await bootstrapModelStateFromHistory();
                applyTimeDecay(state);
                updateModelState(state, signal, options?.learningRateMultiplier);
                state.version = MODEL_STATE_VERSION;
                state.updated_at = new Date().toISOString();
                if (!state.last_decay_at) state.last_decay_at = state.updated_at;
                const saved = await redis.eval(compareAndSet, 1, MODEL_CACHE_KEY, raw || '',
                    JSON.stringify(state), MODEL_TTL_SECONDS);
                if (Number(saved) === 1) {
                    inMemoryState = state;
                    inMemoryLoadedAtMs = Date.now();
                    notifyAiEngine(signal, options);
                    return;
                }
            }
            throw new Error('Concurrent optimizer updates exceeded retry limit');
        }
        if (options?.strict) throw new Error('Shared optimizer state is unavailable');
        const modelState = await loadModelState();
        applyTimeDecay(modelState);
        updateModelState(modelState, signal, options?.learningRateMultiplier);
        await persistModelState(modelState);
        notifyAiEngine(signal, options);
    } catch (error) {
        if (options?.strict) throw error;
        // Request-path training remains best-effort.
    }
}

export async function getRealtimeModelDiagnostics(): Promise<RealtimeModelDiagnostics> {
    const [state, calibration] = await Promise.all([loadModelState(), loadCalibrationProfile()]);
    applyTimeDecay(state);
    const weights = countWeights(state);
    return {
        model_key: MODEL_CACHE_KEY,
        state_version: state.version,
        events: Number.parseFloat(Number(state.events || 0).toFixed(2)),
        positives: Number.parseFloat(Number(state.positives || 0).toFixed(2)),
        empirical_ctr: Number.parseFloat(
            (Number(state.positives || 0) / Math.max(Number(state.events || 0), 1)).toFixed(6)
        ),
        bias: Number.parseFloat(Number(state.bias || 0).toFixed(6)),
        updated_at: state.updated_at,
        last_decay_at: state.last_decay_at,
        weight_counts: weights,
        calibration,
        config: {
            bootstrap_lookback_days: BOOTSTRAP_LOOKBACK_DAYS,
            model_decay_half_life_hours: MODEL_DECAY_HALF_LIFE_HOURS,
            model_min_confidence_events: MODEL_MIN_CONFIDENCE_EVENTS,
            model_ucb_alpha: MODEL_UCB_ALPHA,
            model_refresh_interval_seconds: MODEL_REFRESH_INTERVAL_SECONDS,
            model_min_ctr: MODEL_MIN_CTR,
            model_max_ctr: MODEL_MAX_CTR,
        },
    };
}

export async function runRealtimeModelCalibration(options?: {
    source?: string;
    lookbackHours?: number;
}): Promise<RealtimeModelCalibrationSummary> {
    type CalibrationImpressionRow = {
        campaign_id: string | null;
        _count: { _all: number };
        _avg: { predicted_ctr: number | null };
    };
    type CalibrationClickRow = {
        campaign_id: string | null;
        _count: { _all: number };
    };

    const source = String(options?.source || 'manual').trim() || 'manual';
    const lookbackHours = clamp(
        Number(options?.lookbackHours || DEFAULT_CALIBRATION_LOOKBACK_HOURS),
        1,
        24 * 14
    );
    const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
    const state = await loadModelState();
    let impressionRows: CalibrationImpressionRow[];
    let clickRows: CalibrationClickRow[];
    let decisionCount: number;
    let shadowDivergedCount: number;
    try {
        [impressionRows, clickRows, decisionCount, shadowDivergedCount] = await Promise.all([
            prisma.optimizerFeedbackEvent.groupBy({
                by: ['campaign_id'],
                where: {
                    created_at: { gte: since },
                    event_type: 'impression',
                    model_variant: 'live',
                    campaign_id: { not: null },
                    predicted_ctr: { not: null },
                },
                _count: { _all: true },
                _avg: {
                    predicted_ctr: true,
                },
            }),
            prisma.optimizerFeedbackEvent.groupBy({
                by: ['campaign_id'],
                where: {
                    created_at: { gte: since },
                    event_type: 'click',
                    model_variant: 'live',
                    campaign_id: { not: null },
                },
                _count: { _all: true },
            }),
            prisma.optimizerDecisionEvent.count({
                where: {
                    created_at: { gte: since },
                },
            }),
            prisma.optimizerDecisionEvent.count({
                where: {
                    created_at: { gte: since },
                    shadow_diverged: true,
                },
            }),
        ]);
    } catch (err) {
        if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2021'
        ) {
            const calibration = await persistCalibrationProfile(
                defaultCalibrationProfile('tables_missing')
            );
            const diagnostics = await getRealtimeModelDiagnostics();
            return {
                source,
                looked_back_hours: lookbackHours,
                impression_sample_size: 0,
                click_sample_size: 0,
                campaign_sample_size: 0,
                shadow_divergence_rate: 0,
                calibration,
                diagnostics,
                snapshot_id: null,
            };
        }
        throw err;
    }

    applyTimeDecay(state);
    const clickMap = new Map<string, number>(
        clickRows
            .filter((row) => typeof row.campaign_id === 'string' && row.campaign_id.length > 0)
            .map((row) => [String(row.campaign_id), row._count._all])
    );

    let totalImpressions = 0;
    let totalClicks = 0;
    let weightedPredictedCtr = 0;
    let weightedAbsoluteError = 0;
    let campaignSampleSize = 0;

    for (const row of impressionRows) {
        const campaignId = String(row.campaign_id || '').trim();
        const impressions = Number(row._count._all || 0);
        const avgPredictedCtr = Number(row._avg.predicted_ctr || 0);
        if (
            !campaignId ||
            impressions < DEFAULT_CALIBRATION_MIN_CAMPAIGN_IMPRESSIONS ||
            !Number.isFinite(avgPredictedCtr) ||
            avgPredictedCtr <= 0
        ) {
            continue;
        }

        const clicks = Math.max(0, Number(clickMap.get(campaignId) || 0));
        const observedCtr = clicks / Math.max(impressions, 1);

        totalImpressions += impressions;
        totalClicks += clicks;
        weightedPredictedCtr += avgPredictedCtr * impressions;
        weightedAbsoluteError += Math.abs(observedCtr - avgPredictedCtr) * impressions;
        campaignSampleSize += 1;
    }

    let calibration = defaultCalibrationProfile(
        totalImpressions >= DEFAULT_CALIBRATION_MIN_IMPRESSIONS ? source : 'insufficient_feedback'
    );
    if (totalImpressions >= DEFAULT_CALIBRATION_MIN_IMPRESSIONS && weightedPredictedCtr > 0) {
        const averagePredictedCtr = weightedPredictedCtr / totalImpressions;
        const observedCtr = totalClicks / totalImpressions;
        calibration = {
            version: 1,
            model_key: MODEL_CACHE_KEY,
            multiplier: clamp(observedCtr / Math.max(averagePredictedCtr, 1e-6), 0.65, 1.35),
            bias_offset: clamp(
                logit(clamp(observedCtr, MODEL_MIN_CTR, MODEL_MAX_CTR)) -
                    logit(clamp(averagePredictedCtr, MODEL_MIN_CTR, MODEL_MAX_CTR)),
                -1.25,
                1.25
            ),
            empirical_blend_bonus: clamp((weightedAbsoluteError / totalImpressions) * 2.4, 0, 0.18),
            sample_size: totalImpressions,
            campaign_sample_size: campaignSampleSize,
            average_predicted_ctr: Number.parseFloat(averagePredictedCtr.toFixed(6)),
            observed_ctr: Number.parseFloat(observedCtr.toFixed(6)),
            mae: Number.parseFloat((weightedAbsoluteError / totalImpressions).toFixed(6)),
            shadow_divergence_rate: Number.parseFloat(
                (decisionCount > 0 ? shadowDivergedCount / decisionCount : 0).toFixed(4)
            ),
            updated_at: new Date().toISOString(),
            source,
        };
    } else {
        calibration.shadow_divergence_rate = Number.parseFloat(
            (decisionCount > 0 ? shadowDivergedCount / decisionCount : 0).toFixed(4)
        );
        calibration.sample_size = totalImpressions;
        calibration.campaign_sample_size = campaignSampleSize;
        calibration.updated_at = new Date().toISOString();
    }

    const persistedCalibration = await persistCalibrationProfile(calibration);
    const diagnostics = await getRealtimeModelDiagnostics();
    const snapshot = await prisma.optimizerModelSnapshot.create({
        data: {
            model_key: MODEL_CACHE_KEY,
            model_variant: 'live',
            source,
            state_version: state.version,
            events: Number(state.events || 0),
            positives: Number(state.positives || 0),
            ctr: Number(diagnostics.empirical_ctr || 0),
            bias: Number(state.bias || 0),
            weight_count: diagnostics.weight_counts.total,
            calibration_json: persistedCalibration as unknown as Prisma.InputJsonValue,
            health_json: {
                shadow_divergence_rate: persistedCalibration.shadow_divergence_rate,
                lookback_hours: lookbackHours,
                impressions: totalImpressions,
                clicks: totalClicks,
                campaign_sample_size: campaignSampleSize,
            } as Prisma.InputJsonValue,
            metadata: {
                source,
                lookback_hours: lookbackHours,
                insufficient_feedback: totalImpressions < DEFAULT_CALIBRATION_MIN_IMPRESSIONS,
            } as Prisma.InputJsonValue,
        },
    });

    return {
        source,
        looked_back_hours: lookbackHours,
        impression_sample_size: totalImpressions,
        click_sample_size: totalClicks,
        campaign_sample_size: campaignSampleSize,
        shadow_divergence_rate: persistedCalibration.shadow_divergence_rate,
        calibration: persistedCalibration,
        diagnostics,
        snapshot_id: snapshot.id,
    };
}
