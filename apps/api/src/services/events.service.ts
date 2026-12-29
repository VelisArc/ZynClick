import { randomUUID } from 'node:crypto';
import { Kafka, KafkaConfig, Producer } from 'kafkajs';
import { redis } from '../lib/redis';

export interface AdEventPayload {
    campaign_id: string;
    ad_unit_id: string;
    event_type: 'impression' | 'click' | 'viewable_impression' | 'conversion';
    visitor_id: string;
    network_user_key: string;
    ip_address: string;
    user_agent: string;
    timestamp: number;
    fraud_score?: number;
}

function setting(name: string, fallback: number, min: number, max: number): number {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

const brokers = (process.env.KAFKA_BROKERS || '').split(',').map(v => v.trim()).filter(Boolean);
const enabled = brokers.length > 0 && process.env.KAFKA_ENABLED !== 'false';
const capacity = setting('EVENT_SPOOL_CAPACITY', 100000, 100, 10000000);
const batchSize = setting('EVENT_SPOOL_BATCH_SIZE', 100, 1, 1000);
const maxAttempts = setting('EVENT_SPOOL_MAX_ATTEMPTS', 8, 1, 30);
const maxPending = setting('EVENT_SPOOL_MAX_PENDING', 2000, 10, 100000);
const deadLimit = 1000;
const leaseMs = 120000;
// Hash tags keep the atomic scripts in one Redis Cluster slot.
const keys = ['events:{delivery}:payload', 'events:{delivery}:ready',
    'events:{delivery}:leases', 'events:{delivery}:dead'];
const clock = `local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`;
const enqueueScript = clock + `
if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
if redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2]) == 0 then return 0 end
redis.call('ZADD', KEYS[2], now, ARGV[1])
return 1`;
// Recover expired leases before claiming due work. Each claim consumes an attempt.
const claimScript = clock + `
local expired = redis.call('ZRANGEBYSCORE', KEYS[3], '-inf', now, 'LIMIT', 0, tonumber(ARGV[1]))
for _, id in ipairs(expired) do
    redis.call('ZREM', KEYS[3], id)
    if redis.call('HEXISTS', KEYS[1], id) == 1 then redis.call('ZADD', KEYS[2], now, id) end
end
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now, 'LIMIT', 0, tonumber(ARGV[1]))
local result = {}
for _, id in ipairs(ids) do
    local raw = redis.call('HGET', KEYS[1], id)
    redis.call('ZREM', KEYS[2], id)
    if raw then
        local ok, item = pcall(cjson.decode, raw)
        if not ok or type(item) ~= 'table' or (tonumber(item.attempts) or 0) >= tonumber(ARGV[3]) then
            redis.call('RPUSH', KEYS[4], raw)
            redis.call('LTRIM', KEYS[4], -tonumber(ARGV[4]), -1)
            redis.call('EXPIRE', KEYS[4], 604800)
            redis.call('HDEL', KEYS[1], id)
        else
            item.attempts = (tonumber(item.attempts) or 0) + 1
            local updated = cjson.encode(item)
            redis.call('HSET', KEYS[1], id, updated)
            redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), id)
            table.insert(result, id)
            table.insert(result, updated)
        end
    end
end
return result`;
// A claim token includes its attempt number so an expired worker cannot ack a newer claim.
const finishScript = clock + `
local raw = redis.call('HGET', KEYS[1], ARGV[1])
if not raw or redis.call('ZSCORE', KEYS[3], ARGV[1]) == false then return 0 end
local ok, item = pcall(cjson.decode, raw)
if not ok or tonumber(item.attempts) ~= tonumber(ARGV[2]) then return 0 end
redis.call('ZREM', KEYS[3], ARGV[1])
if ARGV[3] == 'ack' then
    redis.call('HDEL', KEYS[1], ARGV[1])
elseif tonumber(item.attempts) >= tonumber(ARGV[4]) then
    redis.call('RPUSH', KEYS[4], raw)
    redis.call('LTRIM', KEYS[4], -tonumber(ARGV[5]), -1)
    redis.call('EXPIRE', KEYS[4], 604800)
    redis.call('HDEL', KEYS[1], ARGV[1])
else
    redis.call('ZADD', KEYS[2], now + tonumber(ARGV[6]), ARGV[1])
end
return 1`;
const replayScript = clock + `
local available = tonumber(ARGV[1]) - redis.call('HLEN', KEYS[1])
local count = math.min(tonumber(ARGV[2]), available, redis.call('LLEN', KEYS[4]))
local moved = 0
local invalid = 0
for i = 1, count do
    local raw = redis.call('LPOP', KEYS[4])
    if not raw then break end
    local ok, item = pcall(cjson.decode, raw)
    if ok and type(item) == 'table' and type(item.event_id) == 'string'
        and type(item.event) == 'table' and redis.call('HEXISTS', KEYS[1], item.event_id) == 0 then
        item.attempts = 0
        redis.call('HSET', KEYS[1], item.event_id, cjson.encode(item))
        redis.call('ZADD', KEYS[2], now, item.event_id)
        moved = moved + 1
    else
        redis.call('RPUSH', KEYS[4], raw)
        invalid = invalid + 1
    end
end
return {moved, invalid}`;

type Envelope = { event_id: string; event: AdEventPayload; attempts: number };
type Claim = { id: string; item: Envelope };
let producer: Producer | null = null;
let timer: NodeJS.Timeout | undefined;
let work: Promise<void> | undefined;
let stopping = false;
let nextConnectAt = 0;
let lastWarningAt = 0;
const counters = { enqueued: 0, rejected: 0, published: 0, sendFailures: 0, redisFailures: 0 };
const pending = new Set<Promise<boolean>>();

function warn(message: string) {
    if (Date.now() - lastWarningAt > 30000) {
        lastWarningAt = Date.now();
        console.warn('[Event pipeline]', message);
    }
}

async function connectProducer(): Promise<boolean> {
    if (producer) return true;
    if (Date.now() < nextConnectAt || stopping) return false;
    nextConnectAt = Date.now() + 30000;
    let candidate: Producer | undefined;
    try {
        const username = process.env.KAFKA_SASL_USERNAME;
        const password = process.env.KAFKA_SASL_PASSWORD;
        const mechanism = process.env.KAFKA_SASL_MECHANISM || 'plain';
        if ((username || password) && (!username || !password ||
            !['plain', 'scram-sha-256', 'scram-sha-512'].includes(mechanism) ||
            process.env.KAFKA_SSL !== 'true')) {
            warn('Kafka SASL requires credentials, a supported mechanism and TLS');
            return false;
        }
        let sasl: KafkaConfig['sasl'];
        if (username && password) {
            if (mechanism === 'scram-sha-256') sasl = { username, password, mechanism: 'scram-sha-256' };
            else if (mechanism === 'scram-sha-512') sasl = { username, password, mechanism: 'scram-sha-512' };
            else sasl = { username, password, mechanism: 'plain' };
        }
        candidate = new Kafka({
            clientId: 'zynclick-delivery-edge', brokers, requestTimeout: 10000,
            ssl: process.env.KAFKA_SSL === 'true', sasl,
            retry: { initialRetryTime: 300, retries: 1 },
        }).producer({ allowAutoTopicCreation: process.env.NODE_ENV !== 'production' });
        await candidate.connect();
        producer = candidate;
        return true;
    } catch {
        if (candidate) await candidate.disconnect().catch(() => {});
        warn('Kafka connection failed; queued events will be retried');
        return false;
    }
}

async function finishClaims(claims: Claim[], outcome: 'ack' | 'retry') {
    const pipeline = redis.pipeline();
    for (const claim of claims) {
        const delay = Math.min(300000, 1000 * 2 ** Math.min(claim.item.attempts - 1, 8))
            + Math.floor(Math.random() * 1000);
        pipeline.eval(finishScript, 4, ...keys, claim.id, claim.item.attempts,
            outcome, maxAttempts, deadLimit, delay);
    }
    const results = await pipeline.exec();
    if (!results || results.some(([error]) => error)) throw new Error('Event spool acknowledgement failed');
}

async function drainBatch(): Promise<boolean> {
    if (!(await connectProducer()) || !producer) return false;
    const raw = await redis.eval(claimScript, 4, ...keys, batchSize, leaseMs, maxAttempts, deadLimit) as string[];
    const claims: Claim[] = [];
    for (let i = 0; i < raw.length; i += 2) {
        claims.push({ id: raw[i], item: JSON.parse(raw[i + 1]) as Envelope });
    }
    if (!claims.length) return false;
    try {
        await producer.send({
            topic: 'ad-delivery-events', acks: -1,
            messages: claims.map(({ item }) => ({
                key: item.event.campaign_id,
                value: JSON.stringify({ ...item.event, event_id: item.event_id }),
                timestamp: String(item.event.timestamp),
            })),
        });
    } catch {
        counters.sendFailures++;
        const failed = producer;
        producer = null;
        nextConnectAt = Date.now() + 5000;
        if (failed) await failed.disconnect().catch(() => {});
        await finishClaims(claims, 'retry');
        warn('Kafka publish failed; batch scheduled for retry');
        return false;
    }
    // If Redis fails here, leases recover the batch. Consumers deduplicate by event_id.
    await finishClaims(claims, 'ack');
    counters.published += claims.length;
    return true;
}

async function drain(): Promise<void> {
    // Bound each pass so shutdown and other workers can make progress.
    for (let batch = 0; batch < 10 && !stopping; batch++) {
        if (!(await drainBatch())) break;
    }
}

export async function initKafkaProducer(): Promise<void> {
    if (!enabled || timer) return;
    stopping = false;
    const tick = () => {
        if (stopping || work) return;
        work = drain().catch(() => {
            counters.redisFailures++;
            warn('Event spool processing failed; leases will recover');
        }).finally(() => { work = undefined; });
    };
    timer = setInterval(tick, 1000);
    timer.unref();
    tick();
}

export async function closeKafkaProducer(): Promise<void> {
    stopping = true;
    if (timer) clearInterval(timer);
    timer = undefined;
    await Promise.allSettled(pending);
    if (work) await work;
    const active = producer;
    producer = null;
    if (active) await active.disconnect();
}

// Enqueue before publishing. Redis persistence determines durability across host failures.
export function streamAdEvent(event: AdEventPayload): Promise<boolean> {
    if (!enabled || stopping) return Promise.resolve(false);
    if (pending.size >= maxPending) {
        counters.rejected++;
        warn('Event enqueue concurrency limit reached');
        return Promise.resolve(false);
    }
    const task = enqueue(event);
    pending.add(task);
    void task.then(() => pending.delete(task), () => pending.delete(task));
    return task;
}

async function enqueue(event: AdEventPayload): Promise<boolean> {
    const id = randomUUID();
    const item: Envelope = { event_id: id, event, attempts: 0 };
    try {
        const accepted = Number(await redis.eval(enqueueScript, 4, ...keys,
            id, JSON.stringify(item), capacity)) === 1;
        if (accepted) counters.enqueued++;
        else { counters.rejected++; warn('Event spool capacity reached'); }
        return accepted;
    } catch {
        counters.redisFailures++;
        counters.rejected++;
        warn('Redis unavailable; event could not be queued');
        return false;
    }
}

export async function getEventPipelineDiagnostics() {
    const base = { enabled, connected: Boolean(producer), capacity, batchSize, maxAttempts,
        pending: pending.size, maxPending,
        counters: { ...counters } };
    if (!enabled) return { ...base, spool: null };
    try {
        const [total, ready, leased, dead] = await Promise.all([
            redis.hlen(keys[0]), redis.zcard(keys[1]), redis.zcard(keys[2]), redis.llen(keys[3]),
        ]);
        return { ...base, spool: { total, ready, leased, dead } };
    } catch {
        return { ...base, spool: null, spoolUnavailable: true };
    }
}

// Replay retains event IDs so downstream consumers can deduplicate ambiguous publishes.
export async function replayDeadDeliveryEvents(limit: number) {
    if (!enabled) throw new Error('Event pipeline is disabled');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid replay limit');
    const result = await redis.eval(replayScript, 4, ...keys, capacity, limit) as number[];
    return { replayed: Number(result[0]), invalid: Number(result[1]) };
}
