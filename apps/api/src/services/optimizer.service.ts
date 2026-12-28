import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import {
    getRealtimeModelDiagnostics,
    runRealtimeModelCalibration,
    type RealtimeModelCalibrationSummary,
    type RealtimeModelScoreOptions,
} from './realtime-model.service';
import { getOptimizerOfflineQueueDiagnostics } from './optimizer-offline-queue.service';
import { getOfflineRetrainingWorkerDiagnostics } from './optimizer-retraining-worker.service';

const DEFAULT_OPTIMIZER_LOOKBACK_HOURS = 24;
const SHADOW_RANKING_ENABLED =
    String(process.env.AD_SHADOW_RANKING_ENABLED || 'true').toLowerCase() === 'true';

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function toFiniteNumber(value: string | undefined, fallback: number): number {
    const parsed = Number.parseFloat(String(value || '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
}

const SHADOW_UCB_ALPHA_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_SHADOW_UCB_ALPHA_MULTIPLIER, 1.4),
    0.5,
    3
);
const SHADOW_EMPIRICAL_BLEND_OFFSET = clamp(
    toFiniteNumber(process.env.AD_SHADOW_EMPIRICAL_BLEND_OFFSET, 0.1),
    -0.2,
    0.35
);
const SHADOW_BID_LIFT_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_SHADOW_BID_LIFT_MULTIPLIER, 0.94),
    0.6,
    1.3
);
const SHADOW_SCORE_WEIGHT_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_SHADOW_SCORE_WEIGHT_MULTIPLIER, 1.05),
    0.6,
    1.5
);
const SHADOW_COLD_START_MULTIPLIER = clamp(
    toFiniteNumber(process.env.AD_SHADOW_COLD_START_MULTIPLIER, 0.9),
    0.2,
    2
);

function toJsonValue(value: Record<string, unknown> | null | undefined): Prisma.InputJsonValue | undefined {
    return value ? (value as Prisma.InputJsonValue) : undefined;
}

export type OptimizerDecisionLogInput = {
    requestId?: string | null;
    liveCampaignId?: string | null;
    shadowCampaignId?: string | null;
    adUnitId?: string | null;
    siteCode?: string | null;
    slot?: string | null;
    country?: string | null;
    deviceTarget?: string | null;
    platform?: string | null;
    selectionMode?: string | null;
    candidatePoolSize?: number | null;
    shadowPoolSize?: number | null;
    shadowDiverged?: boolean;
    live?: {
        combinedScore?: number | null;
        ruleScore?: number | null;
        modelScore?: number | null;
        predictedCtr?: number | null;
        trustScore?: number | null;
        confidence?: number | null;
    } | null;
    shadow?: {
        combinedScore?: number | null;
        modelScore?: number | null;
        predictedCtr?: number | null;
        trustScore?: number | null;
        confidence?: number | null;
    } | null;
    metadata?: Record<string, unknown> | null;
};

export type OptimizerFeedbackLogInput = {
    eventType: string;
    campaignId?: string | null;
    adUnitId?: string | null;
    siteCode?: string | null;
    slot?: string | null;
    country?: string | null;
    deviceTarget?: string | null;
    platform?: string | null;
    modelVariant?: string | null;
    predictedCtr?: number | null;
    trustScore?: number | null;
    confidence?: number | null;
    modelScore?: number | null;
    billedAmount?: number | null;
    metadata?: Record<string, unknown> | null;
};

export function isShadowRankingEnabled(): boolean {
    return SHADOW_RANKING_ENABLED;
}

export function getShadowRankingScoreOptions(): RealtimeModelScoreOptions {
    return {
        variant: 'shadow',
        ucbAlphaMultiplier: SHADOW_UCB_ALPHA_MULTIPLIER,
        empiricalBlendOffset: SHADOW_EMPIRICAL_BLEND_OFFSET,
        bidLiftMultiplier: SHADOW_BID_LIFT_MULTIPLIER,
        scoreWeightMultiplier: SHADOW_SCORE_WEIGHT_MULTIPLIER,
        coldStartBoostMultiplier: SHADOW_COLD_START_MULTIPLIER,
    };
}

export function getShadowRankingConfig() {
    return {
        enabled: SHADOW_RANKING_ENABLED,
        ucb_alpha_multiplier: SHADOW_UCB_ALPHA_MULTIPLIER,
        empirical_blend_offset: SHADOW_EMPIRICAL_BLEND_OFFSET,
        bid_lift_multiplier: SHADOW_BID_LIFT_MULTIPLIER,
        score_weight_multiplier: SHADOW_SCORE_WEIGHT_MULTIPLIER,
        cold_start_boost_multiplier: SHADOW_COLD_START_MULTIPLIER,
    };
}

export async function recordOptimizerDecisionEvent(
    input: OptimizerDecisionLogInput
): Promise<void> {
    try {
        await prisma.optimizerDecisionEvent.create({
            data: {
                request_id: String(input.requestId || '').trim() || null,
                live_campaign_id: String(input.liveCampaignId || '').trim() || null,
                shadow_campaign_id: String(input.shadowCampaignId || '').trim() || null,
                ad_unit_id: String(input.adUnitId || '').trim() || null,
                site_code: String(input.siteCode || '').trim() || null,
                slot: String(input.slot || '').trim() || null,
                country: String(input.country || '').trim() || null,
                device_target: String(input.deviceTarget || '').trim() || null,
                platform: String(input.platform || '').trim() || null,
                selection_mode: String(input.selectionMode || '').trim() || null,
                candidate_pool_size: Number.isFinite(Number(input.candidatePoolSize))
                    ? Number(input.candidatePoolSize)
                    : null,
                shadow_pool_size: Number.isFinite(Number(input.shadowPoolSize))
                    ? Number(input.shadowPoolSize)
                    : null,
                shadow_diverged: Boolean(input.shadowDiverged),
                live_combined_score: Number.isFinite(Number(input.live?.combinedScore))
                    ? Number(input.live?.combinedScore)
                    : null,
                live_rule_score: Number.isFinite(Number(input.live?.ruleScore))
                    ? Number(input.live?.ruleScore)
                    : null,
                live_model_score: Number.isFinite(Number(input.live?.modelScore))
                    ? Number(input.live?.modelScore)
                    : null,
                live_predicted_ctr: Number.isFinite(Number(input.live?.predictedCtr))
                    ? Number(input.live?.predictedCtr)
                    : null,
                live_trust_score: Number.isFinite(Number(input.live?.trustScore))
                    ? Number(input.live?.trustScore)
                    : null,
                live_confidence: Number.isFinite(Number(input.live?.confidence))
                    ? Number(input.live?.confidence)
                    : null,
                shadow_combined_score: Number.isFinite(Number(input.shadow?.combinedScore))
                    ? Number(input.shadow?.combinedScore)
                    : null,
                shadow_model_score: Number.isFinite(Number(input.shadow?.modelScore))
                    ? Number(input.shadow?.modelScore)
                    : null,
                shadow_predicted_ctr: Number.isFinite(Number(input.shadow?.predictedCtr))
                    ? Number(input.shadow?.predictedCtr)
                    : null,
                shadow_trust_score: Number.isFinite(Number(input.shadow?.trustScore))
                    ? Number(input.shadow?.trustScore)
                    : null,
                shadow_confidence: Number.isFinite(Number(input.shadow?.confidence))
                    ? Number(input.shadow?.confidence)
                    : null,
                metadata: toJsonValue(input.metadata),
            },
        });
    } catch {
        // Optimizer event logging is best-effort.
    }
}

export async function recordOptimizerFeedbackEvent(
    input: OptimizerFeedbackLogInput
): Promise<void> {
    try {
        await prisma.optimizerFeedbackEvent.create({
            data: {
                event_type: String(input.eventType || '').trim() || 'unknown',
                campaign_id: String(input.campaignId || '').trim() || null,
                ad_unit_id: String(input.adUnitId || '').trim() || null,
                site_code: String(input.siteCode || '').trim() || null,
                slot: String(input.slot || '').trim() || null,
                country: String(input.country || '').trim() || null,
                device_target: String(input.deviceTarget || '').trim() || null,
                platform: String(input.platform || '').trim() || null,
                model_variant: String(input.modelVariant || '').trim() || 'live',
                predicted_ctr: Number.isFinite(Number(input.predictedCtr))
                    ? Number(input.predictedCtr)
                    : null,
                trust_score: Number.isFinite(Number(input.trustScore))
                    ? Number(input.trustScore)
                    : null,
                confidence: Number.isFinite(Number(input.confidence))
                    ? Number(input.confidence)
                    : null,
                model_score: Number.isFinite(Number(input.modelScore))
                    ? Number(input.modelScore)
                    : null,
                billed_amount: Number.isFinite(Number(input.billedAmount))
                    ? Number(input.billedAmount)
                    : null,
                metadata: toJsonValue(input.metadata),
            },
        });
    } catch {
        // Optimizer feedback logging is best-effort.
    }
}

export async function runOptimizerCalibration(
    source: 'startup' | 'interval' | 'manual' = 'manual'
): Promise<RealtimeModelCalibrationSummary> {
    return runRealtimeModelCalibration({ source });
}

export async function getOptimizerDiagnostics() {
    type OptimizerImpressionAggregate = {
        _count: { _all: number };
        _avg: {
            predicted_ctr: number | null;
            trust_score: number | null;
            confidence: number | null;
        };
    };

    const lookbackHours = Math.max(
        Number.parseInt(
            process.env.OPTIMIZER_DIAGNOSTICS_LOOKBACK_HOURS ||
                `${DEFAULT_OPTIMIZER_LOOKBACK_HOURS}`,
            10
        ) || DEFAULT_OPTIMIZER_LOOKBACK_HOURS,
        1
    );
    const since = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
    const sinceShort = new Date(Date.now() - 60 * 60 * 1000);
    const [realtimeModel, offlineTrainingQueue, offlineRetrainingWorker] = await Promise.all([
        getRealtimeModelDiagnostics(),
        getOptimizerOfflineQueueDiagnostics(),
        Promise.resolve(getOfflineRetrainingWorkerDiagnostics()),
    ]);
    let latestSnapshot: Awaited<ReturnType<typeof prisma.optimizerModelSnapshot.findFirst>> = null;
    let decisions24h = 0;
    let decisions1h = 0;
    let shadowDiverged24h = 0;
    let impressionAgg: OptimizerImpressionAggregate = {
        _count: { _all: 0 },
        _avg: {
            predicted_ctr: null,
            trust_score: null,
            confidence: null,
        },
    };
    let clickCount = 0;
    let viewableCount = 0;
    try {
        [
            latestSnapshot,
            decisions24h,
            decisions1h,
            shadowDiverged24h,
            impressionAgg,
            clickCount,
            viewableCount,
        ] = await Promise.all([
            prisma.optimizerModelSnapshot.findFirst({
                orderBy: { created_at: 'desc' },
            }),
            prisma.optimizerDecisionEvent.count({
                where: { created_at: { gte: since } },
            }),
            prisma.optimizerDecisionEvent.count({
                where: { created_at: { gte: sinceShort } },
            }),
            prisma.optimizerDecisionEvent.count({
                where: {
                    created_at: { gte: since },
                    shadow_diverged: true,
                },
            }),
            prisma.optimizerFeedbackEvent.aggregate({
                where: {
                    created_at: { gte: since },
                    event_type: 'impression',
                    model_variant: 'live',
                },
                _count: { _all: true },
                _avg: {
                    predicted_ctr: true,
                    trust_score: true,
                    confidence: true,
                },
            }),
            prisma.optimizerFeedbackEvent.count({
                where: {
                    created_at: { gte: since },
                    event_type: 'click',
                    model_variant: 'live',
                },
            }),
            prisma.optimizerFeedbackEvent.count({
                where: {
                    created_at: { gte: since },
                    event_type: 'viewable_impression',
                    model_variant: 'live',
                },
            }),
        ]);
    } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2021')) {
            throw err;
        }
    }

    const impressions = impressionAgg._count._all || 0;
    const clicks = clickCount || 0;
    const observedCtr = impressions > 0 ? clicks / impressions : 0;
    const avgPredictedCtr = Number(impressionAgg._avg.predicted_ctr || 0);
    const shadowDivergenceRate = decisions24h > 0 ? shadowDiverged24h / decisions24h : 0;

    return {
        realtime_model: realtimeModel,
        recent_window: {
            lookback_hours: lookbackHours,
            decisions_last_hour: decisions1h,
            decisions_last_window: decisions24h,
            shadow_diverged_last_window: shadowDiverged24h,
            shadow_divergence_rate: Number.parseFloat(shadowDivergenceRate.toFixed(4)),
            impressions_last_window: impressions,
            clicks_last_window: clicks,
            viewable_impressions_last_window: viewableCount,
            observed_ctr_last_window: Number.parseFloat(observedCtr.toFixed(6)),
            avg_predicted_ctr_last_window: Number.parseFloat(avgPredictedCtr.toFixed(6)),
            avg_trust_score_last_window: Number.parseFloat(
                Number(impressionAgg._avg.trust_score || 0).toFixed(2)
            ),
            avg_confidence_last_window: Number.parseFloat(
                Number(impressionAgg._avg.confidence || 0).toFixed(4)
            ),
        },
        latest_snapshot: latestSnapshot,
        shadow_ranking: getShadowRankingConfig(),
        offline_training_queue: offlineTrainingQueue,
        offline_retraining_worker: offlineRetrainingWorker,
    };
}

export async function warmStartOptimizerSeedData(source = 'admin_manual') {
    const [existingDecisionCount, existingFeedbackCount] = await Promise.all([
        prisma.optimizerDecisionEvent.count(),
        prisma.optimizerFeedbackEvent.count(),
    ]);

    if (existingDecisionCount > 0 || existingFeedbackCount > 0) {
        const calibration = await runRealtimeModelCalibration({ source: 'manual' });
        return {
            seeded: false,
            reason: 'optimizer_activity_already_present',
            existing_decision_events: existingDecisionCount,
            existing_feedback_events: existingFeedbackCount,
            calibration,
        };
    }

    const campaignPool = [
        'warm-campaign-enterprise-core',
        'warm-campaign-growth-labs',
        'warm-campaign-demand-ops',
    ];
    const adUnitPool = ['warm-adunit-home-hero', 'warm-adunit-sidebar-premium'];
    const decisionEvents: Prisma.OptimizerDecisionEventCreateManyInput[] = [];
    const feedbackEvents: Prisma.OptimizerFeedbackEventCreateManyInput[] = [];

    for (let index = 0; index < 180; index += 1) {
        const createdAt = new Date(Date.now() - (180 - index) * 3 * 60 * 1000);
        const liveCampaignId = campaignPool[index % campaignPool.length];
        const shadowCampaignId =
            index % 7 === 0
                ? campaignPool[(index + 1) % campaignPool.length]
                : liveCampaignId;
        const predictedCtr = 0.0115 + (index % 9) * 0.0007;
        const liveScore = 0.84 + (index % 5) * 0.035;
        const shadowScore = liveScore + (index % 7 === 0 ? 0.018 : -0.006);
        const trustScore = 78 + (index % 6) * 3;
        const confidence = 0.58 + (index % 8) * 0.038;

        decisionEvents.push({
            request_id: `warm-start-${index + 1}`,
            live_campaign_id: liveCampaignId,
            shadow_campaign_id: shadowCampaignId,
            ad_unit_id: adUnitPool[index % adUnitPool.length],
            site_code: 'WARM-START-SITE',
            slot: index % 2 === 0 ? 'homepage_hero' : 'content_stream',
            country: index % 4 === 0 ? 'IN' : index % 4 === 1 ? 'US' : 'GB',
            device_target: index % 3 === 0 ? 'MOBILE' : 'DESKTOP',
            platform: 'WEB',
            selection_mode: 'warm_start_seed',
            live_combined_score: liveScore,
            live_rule_score: 0.64 + (index % 4) * 0.03,
            live_model_score: 0.71 + (index % 6) * 0.024,
            live_predicted_ctr: predictedCtr,
            live_trust_score: trustScore,
            live_confidence: confidence,
            shadow_combined_score: shadowScore,
            shadow_model_score: 0.69 + (index % 5) * 0.028,
            shadow_predicted_ctr: predictedCtr + (index % 7 === 0 ? 0.0014 : -0.0004),
            shadow_trust_score: trustScore - (index % 3),
            shadow_confidence: Math.max(0.2, confidence - 0.03),
            candidate_pool_size: 6 + (index % 4),
            shadow_pool_size: 6 + (index % 4),
            shadow_diverged: shadowCampaignId !== liveCampaignId,
            metadata: {
                source,
                seeded: true,
            } as unknown as Prisma.InputJsonValue,
            created_at: createdAt,
        });

        feedbackEvents.push({
            event_type: 'impression',
            campaign_id: liveCampaignId,
            ad_unit_id: adUnitPool[index % adUnitPool.length],
            site_code: 'WARM-START-SITE',
            slot: index % 2 === 0 ? 'homepage_hero' : 'content_stream',
            country: index % 4 === 0 ? 'IN' : index % 4 === 1 ? 'US' : 'GB',
            device_target: index % 3 === 0 ? 'MOBILE' : 'DESKTOP',
            platform: 'WEB',
            model_variant: 'live',
            predicted_ctr: predictedCtr,
            trust_score: trustScore,
            confidence,
            model_score: liveScore,
            billed_amount: 0.24 + (index % 4) * 0.03,
            metadata: {
                source,
                seeded: true,
            } as unknown as Prisma.InputJsonValue,
            created_at: createdAt,
        });

        if (index % 3 !== 0) {
            feedbackEvents.push({
                event_type: 'viewable_impression',
                campaign_id: liveCampaignId,
                ad_unit_id: adUnitPool[index % adUnitPool.length],
                site_code: 'WARM-START-SITE',
                slot: index % 2 === 0 ? 'homepage_hero' : 'content_stream',
                country: index % 4 === 0 ? 'IN' : index % 4 === 1 ? 'US' : 'GB',
                device_target: index % 3 === 0 ? 'MOBILE' : 'DESKTOP',
                platform: 'WEB',
                model_variant: 'live',
                predicted_ctr: predictedCtr,
                trust_score: trustScore,
                confidence,
                model_score: liveScore,
                billed_amount: 0.24 + (index % 4) * 0.03,
                metadata: {
                    source,
                    seeded: true,
                } as unknown as Prisma.InputJsonValue,
                created_at: createdAt,
            });
        }

        if (index % 9 === 0 || index % 11 === 0) {
            feedbackEvents.push({
                event_type: 'click',
                campaign_id: liveCampaignId,
                ad_unit_id: adUnitPool[index % adUnitPool.length],
                site_code: 'WARM-START-SITE',
                slot: index % 2 === 0 ? 'homepage_hero' : 'content_stream',
                country: index % 4 === 0 ? 'IN' : index % 4 === 1 ? 'US' : 'GB',
                device_target: index % 3 === 0 ? 'MOBILE' : 'DESKTOP',
                platform: 'WEB',
                model_variant: 'live',
                predicted_ctr: predictedCtr,
                trust_score: trustScore,
                confidence,
                model_score: liveScore,
                billed_amount: 0.42 + (index % 5) * 0.05,
                metadata: {
                    source,
                    seeded: true,
                } as unknown as Prisma.InputJsonValue,
                created_at: createdAt,
            });
        }
    }

    await prisma.$transaction(async (tx) => {
        await tx.optimizerDecisionEvent.createMany({
            data: decisionEvents,
        });
        await tx.optimizerFeedbackEvent.createMany({
            data: feedbackEvents,
        });
    });

    const calibration = await runRealtimeModelCalibration({ source: 'manual' });

    return {
        seeded: true,
        source,
        created_decision_events: decisionEvents.length,
        created_feedback_events: feedbackEvents.length,
        calibration,
    };
}
