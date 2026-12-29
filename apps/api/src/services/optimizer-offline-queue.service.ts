import { redis } from '../lib/redis';
import {
    claimOptimizerWork, finishOptimizerWork, nextOptimizerAttempt, recoverOptimizerClaims, renewOptimizerWork, unwrapOptimizerPayload,
} from './optimizer-work-queue';
import {
    trainRealtimeModel,
    type RealtimeModelSignal,
} from './realtime-model.service';

const OFFLINE_QUEUE_KEY = 'optimizer:offline-training:queue:v2';
const OFFLINE_QUEUE_SUMMARY_KEY = 'optimizer:offline-training:summary:v2';
const OFFLINE_QUEUE_MAX_ITEMS = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_QUEUE_MAX_ITEMS || '8000', 10) || 8000,
    200
);
const OFFLINE_QUEUE_BATCH_SIZE = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_QUEUE_BATCH_SIZE || '200', 10) || 200,
    10
);
const OFFLINE_QUEUE_SUMMARY_TTL_SECONDS = Math.max(
    Number.parseInt(process.env.OPTIMIZER_OFFLINE_QUEUE_SUMMARY_TTL_SECONDS || '1209600', 10) ||
        1209600,
    3600
);
const OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER = Math.min(
    Math.max(
        Number.parseFloat(process.env.OPTIMIZER_OFFLINE_REPLAY_LEARNING_MULTIPLIER || '0.35') ||
            0.35,
        0.05
    ),
    1
);

type QueuedOptimizerTrainingSignal = RealtimeModelSignal & {
    source?: string;
    enqueued_at?: string;
    metadata?: Record<string, unknown> | null;
};

export type OptimizerOfflineQueueSummary = {
    source: string;
    processed: number;
    failed: number;
    recovered: number;
    retried: number;
    dead_lettered: number;
    queue_depth: number;
    batch_size: number;
    replay_learning_multiplier: number;
    drained_at: string;
};

function isRedisReady(): boolean {
    return redis.status === 'ready';
}

function isRealtimeModelSignal(value: unknown): value is RealtimeModelSignal {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }

    const record = value as Record<string, unknown>;
    const label = record.label;
    return (
        typeof record.campaignId === 'string' &&
        typeof record.campaignCategory === 'string' &&
        typeof record.adUnitCategory === 'string' &&
        Array.isArray(record.interests) &&
        typeof record.deviceTarget === 'string' &&
        typeof record.platform === 'string' &&
        typeof record.creativeMode === 'string' &&
        (label === 0 || label === 1)
    );
}

export async function queueOptimizerTrainingSignal(
    signal: RealtimeModelSignal,
    options?: {
        source?: string;
        metadata?: Record<string, unknown> | null;
    }
): Promise<boolean> {
    if (!isRedisReady()) {
        return false;
    }

    const payload: QueuedOptimizerTrainingSignal = {
        ...signal,
        source: String(options?.source || 'request_feedback').trim() || 'request_feedback',
        enqueued_at: new Date().toISOString(),
        metadata: options?.metadata || null,
    };

    try {
        const result = await redis.multi()
            .rpush(OFFLINE_QUEUE_KEY, JSON.stringify(payload))
            .ltrim(OFFLINE_QUEUE_KEY, -OFFLINE_QUEUE_MAX_ITEMS, -1).exec();
        if (!result || result.some(([error]) => error)) return false;
        return true;
    } catch {
        return false;
    }
}

export async function drainOptimizerTrainingQueue(options?: {
    batchSize?: number;
    source?: string;
}): Promise<OptimizerOfflineQueueSummary> {
    const source = String(options?.source || 'interval').trim() || 'interval';
    const batchSize = Math.max(
        1,
        Math.min(
            Number.parseInt(String(options?.batchSize || OFFLINE_QUEUE_BATCH_SIZE), 10) ||
                OFFLINE_QUEUE_BATCH_SIZE,
            OFFLINE_QUEUE_BATCH_SIZE
        )
    );
    const drainedAt = new Date().toISOString();

    if (!isRedisReady()) {
        return {
            source,
            processed: 0,
            failed: 0,
            recovered: 0,
            retried: 0,
            dead_lettered: 0,
            queue_depth: 0,
            batch_size: batchSize,
            replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
            drained_at: drainedAt,
        };
    }

    const recovered = await recoverOptimizerClaims();
    let processed = 0;
    let failed = 0;
    let retried = 0;
    let deadLettered = 0;
    for (let index = 0; index < batchSize; index += 1) {
        const claim = await claimOptimizerWork();
        if (!claim) break;
        const renewal = setInterval(() => { void renewOptimizerWork(claim.id).catch(() => {}); }, 60000);
        renewal.unref();
        try {
            const parsed = JSON.parse(unwrapOptimizerPayload(claim.raw)) as QueuedOptimizerTrainingSignal;
            if (!isRealtimeModelSignal(parsed)) {
                throw new Error('Invalid optimizer signal');
            }
            await trainRealtimeModel(
                {
                    campaignId: parsed.campaignId,
                    campaignCategory: parsed.campaignCategory,
                    adUnitCategory: parsed.adUnitCategory,
                    interests: parsed.interests,
                    deviceTarget: parsed.deviceTarget,
                    platform: parsed.platform,
                    creativeMode: parsed.creativeMode,
                    label: parsed.label,
                },
                { learningRateMultiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER, strict: true }
            );
        } catch {
            failed += 1;
            const next = nextOptimizerAttempt(claim.raw);
            if (await finishOptimizerWork(claim.id, next.outcome, next.payload)) {
                if (next.outcome === 'retry') retried += 1;
                else deadLettered += 1;
            }
            continue;
        } finally {
            clearInterval(renewal);
        }
        // An acknowledgement failure leaves the claim recoverable after its visibility timeout.
        if (await finishOptimizerWork(claim.id, 'ack')) processed += 1;
    }

    const queueDepth = await redis.llen(OFFLINE_QUEUE_KEY).catch(() => 0);
    const summary: OptimizerOfflineQueueSummary = {
        source,
        processed,
        failed,
        recovered,
        retried,
        dead_lettered: deadLettered,
        queue_depth: Number(queueDepth || 0),
        batch_size: batchSize,
        replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
        drained_at: drainedAt,
    };

    try {
        await redis.set(
            OFFLINE_QUEUE_SUMMARY_KEY,
            JSON.stringify(summary),
            'EX',
            OFFLINE_QUEUE_SUMMARY_TTL_SECONDS
        );
    } catch {
        // Best-effort summary persistence.
    }

    return summary;
}

export async function getOptimizerOfflineQueueDiagnostics(): Promise<{
    queue_depth: number;
    pending_claims: number;
    dead_letter_depth: number;
    max_items: number;
    batch_size: number;
    replay_learning_multiplier: number;
    last_drain: OptimizerOfflineQueueSummary | null;
}> {
    if (!isRedisReady()) {
        return {
            queue_depth: 0,
            pending_claims: 0,
            dead_letter_depth: 0,
            max_items: OFFLINE_QUEUE_MAX_ITEMS,
            batch_size: OFFLINE_QUEUE_BATCH_SIZE,
            replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
            last_drain: null,
        };
    }

    const [queueDepth, lastDrainRaw, pendingClaims, deadLetterDepth] = await Promise.all([
        redis.llen(OFFLINE_QUEUE_KEY).catch(() => 0),
        redis.get(OFFLINE_QUEUE_SUMMARY_KEY).catch(() => null),
        redis.zcard('optimizer:offline-training:deadlines:v1').catch(() => 0),
        redis.llen('optimizer:offline-training:dead:v1').catch(() => 0),
    ]);

    let lastDrain: OptimizerOfflineQueueSummary | null = null;
    if (lastDrainRaw) {
        try {
            lastDrain = JSON.parse(String(lastDrainRaw || '{}')) as OptimizerOfflineQueueSummary;
        } catch {
            lastDrain = null;
        }
    }

    return {
        queue_depth: Number(queueDepth || 0),
        pending_claims: pendingClaims,
        dead_letter_depth: deadLetterDepth,
        max_items: OFFLINE_QUEUE_MAX_ITEMS,
        batch_size: OFFLINE_QUEUE_BATCH_SIZE,
        replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
        last_drain: lastDrain,
    };
}
