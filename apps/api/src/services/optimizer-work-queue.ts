import { randomUUID } from 'node:crypto';
import { redis } from '../lib/redis';

const QUEUE = 'optimizer:offline-training:queue:v2';
const CLAIMS = 'optimizer:offline-training:claims:v1';
const DEADLINES = 'optimizer:offline-training:deadlines:v1';
const DEAD = 'optimizer:offline-training:dead:v1';
const VISIBILITY_MS = 300000;
const MAX_ATTEMPTS = 3;
const DEAD_LIMIT = 1000;

// A claim moves one message atomically. Expired claims are recovered by the next worker.
const recoverScript = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 200)
for _, id in ipairs(ids) do
  local value = redis.call('HGET', KEYS[1], id)
  if value then redis.call('RPUSH', KEYS[3], value) end
  redis.call('HDEL', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
return #ids`;
const claimScript = `
local value = redis.call('LPOP', KEYS[1])
if not value then return false end
redis.call('HSET', KEYS[2], ARGV[1], value)
redis.call('ZADD', KEYS[3], ARGV[2], ARGV[1])
return value`;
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
    return Number(await redis.eval(recoverScript, 3, CLAIMS, DEADLINES, QUEUE, Date.now()));
}

export async function claimOptimizerWork(): Promise<{ id: string; raw: string } | null> {
    const id = randomUUID();
    const raw = await redis.eval(claimScript, 3, QUEUE, CLAIMS, DEADLINES, id, Date.now() + VISIBILITY_MS);
    return typeof raw === 'string' ? { id, raw } : null;
}

export async function finishOptimizerWork(
    id: string, outcome: 'ack' | 'retry' | 'dead', payload = ''
): Promise<boolean> {
    return Number(await redis.eval(finishScript, 4, QUEUE, CLAIMS, DEADLINES, DEAD, id, outcome, payload)) === 1;
}

export function nextOptimizerAttempt(raw: string): { outcome: 'retry' | 'dead'; payload: string } {
    try {
        const value = JSON.parse(raw) as Record<string, unknown>;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid message');
        const prior = Number(value.queue_attempts);
        const attempts = (Number.isSafeInteger(prior) && prior >= 0 ? prior : 0) + 1;
        return { outcome: attempts >= MAX_ATTEMPTS ? 'dead' : 'retry', payload: JSON.stringify({ ...value, queue_attempts: attempts }) };
    } catch {
        return { outcome: 'dead', payload: raw };
    }
}
