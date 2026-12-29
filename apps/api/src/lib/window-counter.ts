import { redis } from './redis';

export type WindowCount = { count: number; resetSeconds: number };

// Bound local fallback state even when clients continuously rotate addresses.
// At capacity, unknown keys share one bucket until expired entries are reclaimed.
export class LocalWindowCounter {
    private readonly buckets = new Map<string, { count: number; expiresAt: number }>();
    private overflow = { count: 0, expiresAt: 0 };
    private nextSweep = 0;

    constructor(private readonly capacity = 50000) {}

    consume(key: string, seconds: number, now = Date.now()): WindowCount {
        if (now >= this.nextSweep) {
            for (const [id, bucket] of this.buckets) {
                if (bucket.expiresAt <= now) this.buckets.delete(id);
            }
            this.nextSweep = now + 10000;
        }
        let bucket = this.buckets.get(key);
        if (!bucket && this.buckets.size >= this.capacity) {
            bucket = this.overflow;
        } else if (!bucket) {
            bucket = { count: 0, expiresAt: 0 };
            this.buckets.set(key, bucket);
        }
        if (bucket.expiresAt <= now) {
            bucket.count = 0;
            bucket.expiresAt = now + seconds * 1000;
        }
        bucket.count += 1;
        return { count: bucket.count, resetSeconds: Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000)) };
    }
}

// Increment and expiration must be atomic so a failed connection cannot leave
// a permanent rate-limit key behind between INCR and EXPIRE.
const CONSUME_WINDOW = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if count == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;

const RESERVE_WINDOW = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
if count >= tonumber(ARGV[1]) then return 0 end
count = redis.call('INCR', KEYS[1])
if count == 1 or ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 1`;

/** Reserve one permit without incrementing an already exhausted window. */
export async function reserveSharedWindow(key: string, seconds: number, limit: number): Promise<boolean> {
    if (!Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(seconds * 1000) ||
        !Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid reservation window');
    if (redis.status !== 'ready') throw new Error('Shared counter unavailable');
    return Number(await redis.eval(RESERVE_WINDOW, 1, key, limit, seconds * 1000)) === 1;
}

/** Increment a shared window atomically. Callers choose their outage policy. */
export async function consumeSharedWindow(key: string, seconds: number): Promise<WindowCount> {
    if (!Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(seconds * 1000)) {
        throw new RangeError('Invalid counter window');
    }
    if (redis.status !== 'ready') throw new Error('Shared counter unavailable');
    const result = await redis.eval(CONSUME_WINDOW, 1, key, seconds * 1000) as [number, number];
    return { count: Number(result[0]), resetSeconds: Math.max(1, Math.ceil(Number(result[1]) / 1000)) };
}

export async function consumeWindow(
    key: string,
    seconds: number,
    fallback: LocalWindowCounter
): Promise<WindowCount> {
    if (redis.status === 'ready') {
        try {
            return await consumeSharedWindow(key, seconds);
        } catch {
            // Preserve local protection while the shared counter is unavailable.
        }
    }
    return fallback.consume(key, seconds);
}
