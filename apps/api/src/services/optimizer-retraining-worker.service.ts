import { AdCategory, DeviceTarget, InventoryPlatform } from '@prisma/client';
import { detectCreativeMode } from '../constants/campaign';
import prisma from '../lib/prisma';
import { drainOptimizerTrainingQueue } from './optimizer-offline-queue.service';
import { RealtimeModelSignal, trainRealtimeModel } from './realtime-model.service';

const OFFLINE_RETRAIN_ENABLED =
    String(process.env.OPTIMIZER_OFFLINE_RETRAIN_ENABLED || 'true').toLowerCase() === 'true';
const OFFLINE_RETRAIN_LOOKBACK_HOURS = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_RETRAIN_LOOKBACK_HOURS || '96', 10) || 96,
    1
);
const OFFLINE_RETRAIN_REPLAY_LIMIT = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_RETRAIN_REPLAY_LIMIT || '400', 10) || 400,
    20
);
const OFFLINE_RETRAIN_LEARNING_MULTIPLIER = Math.max(
    Number.parseFloat(process.env.OPTIMIZER_OFFLINE_RETRAIN_LEARNING_MULTIPLIER || '0.22') || 0.22,
    0.01
);
// Multi-pass replay: train on the same batch multiple times with decaying LR
const OFFLINE_RETRAIN_PASSES = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_RETRAIN_PASSES || '3', 10) || 3,
    1
);
const OFFLINE_RETRAIN_PASS_DECAY = [1.0, 0.6, 0.35, 0.2, 0.12];
// Prioritized replay: clicks are more valuable training signals
const OFFLINE_RETRAIN_CLICK_PRIORITY = Math.max(
    Number.parseFloat(process.env.OPTIMIZER_OFFLINE_RETRAIN_CLICK_PRIORITY || '3.0') || 3.0,
    1
);

export type OfflineRetrainingWorkerSummary = {
    enabled: boolean;
    source: string;
    looked_back_hours: number;
    replay_limit: number;
    learning_multiplier: number;
    queue_processed: number;
    replayed_events: number;
    replayed_clicks: number;
    replayed_impressions: number;
    skipped_reason: string | null;
    ran_at: string;
    duration_ms: number;
};

let inFlightWorker: Promise<OfflineRetrainingWorkerSummary> | null = null;
let lastWorkerSummary: OfflineRetrainingWorkerSummary | null = null;

function asObjectRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function toCategory(value: unknown, fallback: AdCategory = AdCategory.GENERAL): AdCategory {
    const normalized = String(value || fallback)
        .trim()
        .toUpperCase();
    return Object.values(AdCategory).includes(normalized as AdCategory)
        ? (normalized as AdCategory)
        : fallback;
}

function toDeviceTarget(value: unknown, fallback: DeviceTarget = DeviceTarget.ALL): DeviceTarget {
    const normalized = String(value || fallback)
        .trim()
        .toUpperCase();
    return Object.values(DeviceTarget).includes(normalized as DeviceTarget)
        ? (normalized as DeviceTarget)
        : fallback;
}

function toPlatform(
    value: unknown,
    fallback: InventoryPlatform = InventoryPlatform.WEB
): InventoryPlatform {
    const normalized = String(value || fallback)
        .trim()
        .toUpperCase();
    return Object.values(InventoryPlatform).includes(normalized as InventoryPlatform)
        ? (normalized as InventoryPlatform)
        : fallback;
}

function toCreativeMode(value: unknown, fallbackTargetUrl: string): RealtimeModelSignal['creativeMode'] {
    const normalized = String(value || '').trim().toUpperCase();
    if (normalized === 'IMAGE_ONLY') {
        return 'IMAGE_ONLY';
    }
    if (normalized === 'IMAGE_WITH_LINK') {
        return 'IMAGE_WITH_LINK';
    }
    return detectCreativeMode(fallbackTargetUrl) === 'IMAGE_ONLY'
        ? 'IMAGE_ONLY'
        : 'IMAGE_WITH_LINK';
}

function parseInterests(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return Array.from(
        new Set(
            value
                .map((entry) => String(entry || '').trim().toUpperCase())
                .filter((entry) => entry.length > 0)
        )
    ).slice(0, 8);
}

function buildSkippedSummary(source: string, reason: string): OfflineRetrainingWorkerSummary {
    return {
        enabled: OFFLINE_RETRAIN_ENABLED,
        source,
        looked_back_hours: OFFLINE_RETRAIN_LOOKBACK_HOURS,
        replay_limit: OFFLINE_RETRAIN_REPLAY_LIMIT,
        learning_multiplier: OFFLINE_RETRAIN_LEARNING_MULTIPLIER,
        queue_processed: 0,
        replayed_events: 0,
        replayed_clicks: 0,
        replayed_impressions: 0,
        skipped_reason: reason,
        ran_at: new Date().toISOString(),
        duration_ms: 0,
    };
}

export async function triggerOfflineRetrainingWorker(
    source: 'startup' | 'interval' | 'manual' = 'manual'
): Promise<OfflineRetrainingWorkerSummary> {
    if (!OFFLINE_RETRAIN_ENABLED) {
        const summary = buildSkippedSummary(source, 'disabled');
        lastWorkerSummary = summary;
        return summary;
    }

    if (inFlightWorker) {
        return inFlightWorker;
    }

    inFlightWorker = (async () => {
        const startedAt = Date.now();
        const queueSummary = await drainOptimizerTrainingQueue({
            source: `${source}:queue-replay`,
        });
        const since = new Date(Date.now() - OFFLINE_RETRAIN_LOOKBACK_HOURS * 60 * 60 * 1000);
        const feedbackEvents = await prisma.optimizerFeedbackEvent.findMany({
            where: {
                created_at: { gte: since },
                campaign_id: { not: null },
                event_type: { in: ['click', 'impression'] },
            },
            orderBy: { created_at: 'desc' },
            take: OFFLINE_RETRAIN_REPLAY_LIMIT,
        });

        if (feedbackEvents.length === 0) {
            const summary = {
                enabled: true,
                source,
                looked_back_hours: OFFLINE_RETRAIN_LOOKBACK_HOURS,
                replay_limit: OFFLINE_RETRAIN_REPLAY_LIMIT,
                learning_multiplier: OFFLINE_RETRAIN_LEARNING_MULTIPLIER,
                queue_processed: queueSummary.processed,
                replayed_events: 0,
                replayed_clicks: 0,
                replayed_impressions: 0,
                skipped_reason: 'no_recent_feedback',
                ran_at: new Date().toISOString(),
                duration_ms: Date.now() - startedAt,
            } satisfies OfflineRetrainingWorkerSummary;
            lastWorkerSummary = summary;
            return summary;
        }

        const campaignIds = Array.from(
            new Set(
                feedbackEvents
                    .map((event) => String(event.campaign_id || '').trim())
                    .filter(Boolean)
            )
        );
        const adUnitIds = Array.from(
            new Set(
                feedbackEvents
                    .map((event) => String(event.ad_unit_id || '').trim())
                    .filter(Boolean)
            )
        );

        const [campaigns, adUnits] = await Promise.all([
            prisma.campaign.findMany({
                where: { id: { in: campaignIds } },
                select: {
                    id: true,
                    category: true,
                    platform: true,
                    target_url: true,
                    device_target: true,
                },
            }),
            prisma.adUnit.findMany({
                where: { id: { in: adUnitIds } },
                select: {
                    id: true,
                    category: true,
                },
            }),
        ]);

        const campaignMap = new Map(campaigns.map((campaign) => [campaign.id, campaign] as const));
        const adUnitMap = new Map(adUnits.map((adUnit) => [adUnit.id, adUnit] as const));

        // ── Prioritized Experience Replay ────────────────────────────
        // Sort by importance: clicks first (high-value signal), then by recency
        type ReplayableEvent = {
            signal: RealtimeModelSignal;
            priority: number;
        };
        const replayableEvents: ReplayableEvent[] = [];

        for (const event of feedbackEvents) {
            const campaignId = String(event.campaign_id || '').trim();
            if (!campaignId) {
                continue;
            }
            const campaign = campaignMap.get(campaignId);
            if (!campaign) {
                continue;
            }
            const metadata = asObjectRecord(event.metadata);
            const adUnit = event.ad_unit_id ? adUnitMap.get(String(event.ad_unit_id)) : null;
            const isClick = String(event.event_type || '').trim().toLowerCase() === 'click';
            const signal: RealtimeModelSignal = {
                campaignId,
                campaignCategory: toCategory(campaign.category),
                adUnitCategory: toCategory(adUnit?.category, toCategory(campaign.category)),
                interests: parseInterests(metadata.interests),
                deviceTarget: toDeviceTarget(event.device_target || campaign.device_target),
                platform: toPlatform(event.platform || campaign.platform),
                creativeMode: toCreativeMode(metadata.creative_mode, campaign.target_url),
                label: isClick ? 1 : 0,
            };
            // Click events get higher replay priority
            const priority = isClick ? OFFLINE_RETRAIN_CLICK_PRIORITY : 1.0;
            replayableEvents.push({ signal, priority });
        }

        // Sort by priority descending (curriculum learning: hard/valuable samples first)
        replayableEvents.sort((a, b) => b.priority - a.priority);

        let replayedEvents = 0;
        let replayedClicks = 0;
        let replayedImpressions = 0;

        // ── Multi-Pass Training with Decaying Learning Rates ────────
        const passes = Math.min(OFFLINE_RETRAIN_PASSES, OFFLINE_RETRAIN_PASS_DECAY.length);
        for (let pass = 0; pass < passes; pass += 1) {
            const passDecay = OFFLINE_RETRAIN_PASS_DECAY[pass] || 0.1;
            const passLr = OFFLINE_RETRAIN_LEARNING_MULTIPLIER * passDecay;

            for (const { signal } of replayableEvents) {
                await trainRealtimeModel(signal, {
                    learningRateMultiplier: passLr,
                });
                if (pass === 0) {
                    replayedEvents += 1;
                    if (signal.label === 1) {
                        replayedClicks += 1;
                    } else {
                        replayedImpressions += 1;
                    }
                }
            }
        }

        const summary = {
            enabled: true,
            source,
            looked_back_hours: OFFLINE_RETRAIN_LOOKBACK_HOURS,
            replay_limit: OFFLINE_RETRAIN_REPLAY_LIMIT,
            learning_multiplier: OFFLINE_RETRAIN_LEARNING_MULTIPLIER,
            queue_processed: queueSummary.processed,
            replayed_events: replayedEvents,
            replayed_clicks: replayedClicks,
            replayed_impressions: replayedImpressions,
            skipped_reason: replayedEvents === 0 ? 'no_replayable_events' : null,
            ran_at: new Date().toISOString(),
            duration_ms: Date.now() - startedAt,
        } satisfies OfflineRetrainingWorkerSummary;
        lastWorkerSummary = summary;
        return summary;
    })();

    try {
        return await inFlightWorker;
    } finally {
        inFlightWorker = null;
    }
}

export function getOfflineRetrainingWorkerDiagnostics() {
    return {
        enabled: OFFLINE_RETRAIN_ENABLED,
        lookback_hours: OFFLINE_RETRAIN_LOOKBACK_HOURS,
        replay_limit: OFFLINE_RETRAIN_REPLAY_LIMIT,
        learning_multiplier: OFFLINE_RETRAIN_LEARNING_MULTIPLIER,
        in_flight: Boolean(inFlightWorker),
        last_run: lastWorkerSummary,
    };
}
