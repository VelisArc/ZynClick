import { redis } from '../lib/redis';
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
    const label = Number(record.label);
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
        // Keep the queue bounded atomically across concurrent API replicas.
        await redis.multi()
            .rpush(OFFLINE_QUEUE_KEY, JSON.stringify(payload))
            .ltrim(OFFLINE_QUEUE_KEY, -OFFLINE_QUEUE_MAX_ITEMS, -1)
            .exec().then((results) => {
                if (!results || results.some(([error]) => error)) {
                    throw new Error('Optimizer queue transaction failed');
                }
            });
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
            queue_depth: 0,
            batch_size: batchSize,
            replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
            drained_at: drainedAt,
        };
    }

    const items: string[] = [];
    for (let index = 0; index < batchSize; index += 1) {
        const item = await redis.lpop(OFFLINE_QUEUE_KEY);
        if (!item) {
            break;
        }
        items.push(item);
    }

    let processed = 0;
    let failed = 0;
    for (const raw of items) {
        try {
            const parsed = JSON.parse(String(raw || '{}')) as QueuedOptimizerTrainingSignal;
            if (!isRealtimeModelSignal(parsed)) {
                failed += 1;
                continue;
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
                { learningRateMultiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER }
            );
            processed += 1;
        } catch {
            failed += 1;
        }
    }

    const queueDepth = await redis.llen(OFFLINE_QUEUE_KEY).catch(() => 0);
    const summary: OptimizerOfflineQueueSummary = {
        source,
        processed,
        failed,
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
    max_items: number;
    batch_size: number;
    replay_learning_multiplier: number;
    last_drain: OptimizerOfflineQueueSummary | null;
}> {
    if (!isRedisReady()) {
        return {
            queue_depth: 0,
            max_items: OFFLINE_QUEUE_MAX_ITEMS,
            batch_size: OFFLINE_QUEUE_BATCH_SIZE,
            replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
            last_drain: null,
        };
    }

    const [queueDepth, lastDrainRaw] = await Promise.all([
        redis.llen(OFFLINE_QUEUE_KEY).catch(() => 0),
        redis.get(OFFLINE_QUEUE_SUMMARY_KEY).catch(() => null),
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
        max_items: OFFLINE_QUEUE_MAX_ITEMS,
        batch_size: OFFLINE_QUEUE_BATCH_SIZE,
        replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
        last_drain: lastDrain,
    };
}
