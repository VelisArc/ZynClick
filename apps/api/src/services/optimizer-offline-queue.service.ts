import { randomUUID } from 'node:crypto';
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


// Redis leases keep popped signals recoverable until training has finished.
// Delivery is at least once. A worker crash after training can replay a signal.
const PROCESSING_KEY = 'optimizer:offline-training:processing:v1';
const LEASES_KEY = 'optimizer:offline-training:leases:v1';
const DEAD_KEY = 'optimizer:offline-training:dead:v1';
const LEASE_MS = Math.max(30000, Math.min(3600000,
    Number.parseInt(process.env.OPTIMIZER_QUEUE_LEASE_MS || '300000', 10) || 300000));
const MAX_ATTEMPTS = Math.max(1, Math.min(10,
    Number.parseInt(process.env.OPTIMIZER_QUEUE_MAX_ATTEMPTS || '3', 10) || 3));
const DEAD_LIMIT = 1000;

// Redis TIME avoids lease disagreements between API replicas.
const QUEUE_LUA = `
local function nowms()
    local t = redis.call('TIME')
    return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local function requeue(entry, maxAttempts, queueLimit, deadLimit)
    if entry.attempts >= maxAttempts then
        redis.call('RPUSH', KEYS[4], entry.payload)
        redis.call('LTRIM', KEYS[4], -deadLimit, -1)
        return 'dead'
    end
    redis.call('RPUSH', KEYS[1], cjson.encode({
        _zynclick_queue = 1, payload = entry.payload, attempts = entry.attempts
    }))
    redis.call('LTRIM', KEYS[1], -queueLimit, -1)
    return 'requeued'
end
`;
const CLAIM_LUA = QUEUE_LUA + `
local raw = redis.call('LPOP', KEYS[1])
if not raw then return nil end
local payload = raw
local attempts = 0
local ok, decoded = pcall(cjson.decode, raw)
if ok and type(decoded) == 'table' and decoded._zynclick_queue == 1
    and type(decoded.payload) == 'string' then
    payload = decoded.payload
    attempts = tonumber(decoded.attempts) or 0
end
attempts = attempts + 1
redis.call('HSET', KEYS[2], ARGV[1], cjson.encode({payload = payload, attempts = attempts}))
redis.call('ZADD', KEYS[3], nowms() + tonumber(ARGV[2]), ARGV[1])
return {payload, tostring(attempts)}
`;
const FINISH_LUA = QUEUE_LUA + `
local raw = redis.call('HGET', KEYS[2], ARGV[1])
if not raw then return 'missing' end
local result = 'acked'
if ARGV[2] == 'failed' then
    result = requeue(cjson.decode(raw), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5]))
end
redis.call('HDEL', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return result
`;
const RECOVER_LUA = QUEUE_LUA + `
local ids = redis.call('ZRANGEBYSCORE', KEYS[3], '-inf', nowms(), 'LIMIT', 0, ARGV[1])
local recovered = 0
local dead = 0
for _, id in ipairs(ids) do
    local raw = redis.call('HGET', KEYS[2], id)
    if raw then
        local result = requeue(cjson.decode(raw), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
        if result == 'dead' then dead = dead + 1 else recovered = recovered + 1 end
    end
    redis.call('HDEL', KEYS[2], id)
    redis.call('ZREM', KEYS[3], id)
end
return {recovered, dead}
`;
const RENEW_LUA = QUEUE_LUA + `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 0 then return 0 end
redis.call('ZADD', KEYS[3], nowms() + tonumber(ARGV[2]), ARGV[1])
return 1
`;
const queueKeys = [OFFLINE_QUEUE_KEY, PROCESSING_KEY, LEASES_KEY, DEAD_KEY];
function queueEval(script: string, ...args: (string | number)[]) {
    return redis.eval(script, queueKeys.length, ...queueKeys, ...args);
}
export async function drainOptimizerTrainingQueue(options?: {
    batchSize?: number;
    source?: string;
}): Promise<OptimizerOfflineQueueSummary> {
    const source = String(options?.source || 'interval').trim() || 'interval';
    const batchSize = Math.max(1, Math.min(
        Number.parseInt(String(options?.batchSize || OFFLINE_QUEUE_BATCH_SIZE), 10) ||
            OFFLINE_QUEUE_BATCH_SIZE,
        OFFLINE_QUEUE_BATCH_SIZE
    ));
    const summary: OptimizerOfflineQueueSummary = {
        source, processed: 0, failed: 0, queue_depth: 0, batch_size: batchSize,
        replay_learning_multiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER,
        drained_at: new Date().toISOString(),
    };
    if (!isRedisReady()) return summary;

    await queueEval(RECOVER_LUA, batchSize, MAX_ATTEMPTS, OFFLINE_QUEUE_MAX_ITEMS, DEAD_LIMIT);
    for (let index = 0; index < batchSize; index++) {
        const token = randomUUID();
        const claim = await queueEval(CLAIM_LUA, token, LEASE_MS) as [string, string] | null;
        if (!claim) break;
        const renewal = setInterval(() => {
            void queueEval(RENEW_LUA, token, LEASE_MS).catch(() => {});
        }, Math.floor(LEASE_MS / 3));
        renewal.unref();
        let outcome: 'success' | 'failed' = 'failed';
        try {
            const parsed = JSON.parse(claim[0]) as QueuedOptimizerTrainingSignal;
            if (!isRealtimeModelSignal(parsed)) throw new Error('Invalid training signal');
            await trainRealtimeModel({
                campaignId: parsed.campaignId,
                campaignCategory: parsed.campaignCategory,
                adUnitCategory: parsed.adUnitCategory,
                interests: parsed.interests,
                deviceTarget: parsed.deviceTarget,
                platform: parsed.platform,
                creativeMode: parsed.creativeMode,
                label: parsed.label,
            }, { learningRateMultiplier: OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER });
            outcome = 'success';
            summary.processed++;
        } catch {
            summary.failed++;
        } finally {
            clearInterval(renewal);
        }
        // If acknowledgement fails, the lease remains recoverable by another worker.
        await queueEval(FINISH_LUA, token, outcome, MAX_ATTEMPTS, OFFLINE_QUEUE_MAX_ITEMS, DEAD_LIMIT);
    }
    summary.queue_depth = Number(await redis.llen(OFFLINE_QUEUE_KEY));
    try {
        await redis.set(OFFLINE_QUEUE_SUMMARY_KEY, JSON.stringify(summary),
            'EX', OFFLINE_QUEUE_SUMMARY_TTL_SECONDS);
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
