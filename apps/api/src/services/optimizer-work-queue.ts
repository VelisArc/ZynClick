import { randomUUID } from 'node:crypto';
import { redis } from '../lib/redis';

const QUEUE = 'optimizer:offline-training:queue:v2';
const CLAIMS = 'optimizer:offline-training:claims:v1';
const DEADLINES = 'optimizer:offline-training:deadlines:v1';
const DEAD = 'optimizer:offline-training:dead:v1';
const VISIBILITY_MS = 300000;
const MAX_ATTEMPTS = 3;
const DEAD_LIMIT = 1000;

// Use the Redis clock for leases across replicas. Crashed claims consume an attempt.
const clock = `local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`;
const recoverScript = clock + `
local ids = redis.call('ZRANGEBYSCORE', KEYS[3], '-inf', now, 'LIMIT', 0, 200)
for _, id in ipairs(ids) do
    local raw = redis.call('HGET', KEYS[2], id)
    if raw then
        local ok, value = pcall(cjson.decode, raw)
        local attempts = 0
        local payload = raw
        if ok and type(value) == 'table' then
            if value._zynclick_retry_v1 == true and type(value.payload) == 'string' then
                payload = value.payload
                attempts = tonumber(value.attempts) or 0
            else
                attempts = tonumber(value.queue_attempts) or 0
            end
        end
        attempts = attempts + 1
        local envelope = cjson.encode({_zynclick_retry_v1 = true, payload = payload, attempts = attempts})
        if attempts >= tonumber(ARGV[1]) then
            redis.call('RPUSH', KEYS[4], envelope)
            redis.call('LTRIM', KEYS[4], -tonumber(ARGV[2]), -1)
        else
            redis.call('RPUSH', KEYS[1], envelope)
        end
    end
    redis.call('HDEL', KEYS[2], id)
    redis.call('ZREM', KEYS[3], id)
end
return #ids`;
const claimScript = clock + `
local value = redis.call('LPOP', KEYS[1])
if not value then return false end
redis.call('HSET', KEYS[2], ARGV[1], value)
redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), ARGV[1])
return value`;
const renewScript = clock + `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 0 then return 0 end
redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), ARGV[1])
return 1`;
const finishScript = `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 0 then return 0 end
if ARGV[2] == 'retry' then redis.call('RPUSH', KEYS[1], ARGV[3]) end
if ARGV[2] == 'dead' then
    redis.call('RPUSH', KEYS[4], ARGV[3])
    redis.call('LTRIM', KEYS[4], -${DEAD_LIMIT}, -1)
end
redis.call('HDEL', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return 1`;

export async function recoverOptimizerClaims(): Promise<number> {
    return Number(await redis.eval(recoverScript, 4, QUEUE, CLAIMS, DEADLINES, DEAD,
        MAX_ATTEMPTS, DEAD_LIMIT));
}

export async function claimOptimizerWork(): Promise<{ id: string; raw: string } | null> {
    const id = randomUUID();
    const raw = await redis.eval(claimScript, 3, QUEUE, CLAIMS, DEADLINES, id, VISIBILITY_MS);
    return typeof raw === 'string' ? { id, raw } : null;
}

export async function renewOptimizerWork(id: string): Promise<boolean> {
    return Number(await redis.eval(renewScript, 3, QUEUE, CLAIMS, DEADLINES, id, VISIBILITY_MS)) === 1;
}

export async function finishOptimizerWork(
    id: string, outcome: 'ack' | 'retry' | 'dead', payload = ''
): Promise<boolean> {
    return Number(await redis.eval(finishScript, 4, QUEUE, CLAIMS, DEADLINES, DEAD, id, outcome, payload)) === 1;
}

// Keep the original JSON as a string so Redis Lua never changes empty arrays.
export function unwrapOptimizerPayload(raw: string): string {
    try {
        const envelope = JSON.parse(raw) as Record<string, unknown>;
        const payload = envelope && envelope._zynclick_retry_v1 === true && typeof envelope.payload === 'string'
            ? envelope.payload : raw;
        const value = JSON.parse(payload) as Record<string, unknown>;
        if (!value || typeof value !== 'object' || Array.isArray(value) || value.campaignId) return payload;
        // Older Python producers used snake_case on the same Redis queue.
        if (typeof value.campaign_id !== 'string') return payload;
        return JSON.stringify({
            ...value, campaignId: value.campaign_id, campaignCategory: value.campaign_category,
            adUnitCategory: value.ad_unit_category, deviceTarget: value.device_target,
            creativeMode: value.creative_mode,
        });
    } catch { return raw; }
}

export function nextOptimizerAttempt(raw: string): { outcome: 'retry' | 'dead'; payload: string } {
    try {
        const value = JSON.parse(raw) as Record<string, unknown>;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid message');
        const wrapped = value._zynclick_retry_v1 === true && typeof value.payload === 'string';
        const prior = Number(wrapped ? value.attempts : value.queue_attempts);
        const attempts = (Number.isSafeInteger(prior) && prior >= 0 ? prior : 0) + 1;
        return {
            outcome: attempts >= MAX_ATTEMPTS ? 'dead' : 'retry',
            payload: JSON.stringify({ _zynclick_retry_v1: true,
                payload: wrapped ? value.payload : raw, attempts }),
        };
    } catch { return { outcome: 'dead', payload: raw }; }
}
