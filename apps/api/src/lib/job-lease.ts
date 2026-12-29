import { randomUUID } from 'node:crypto';
import { redis } from './redis';

const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1]) end return 0`;

export interface LeaseStore {
    acquire(key: string, token: string, ttl: number): Promise<boolean>;
    renew(key: string, token: string, ttl: number): Promise<boolean>;
    release(key: string, token: string): Promise<void>;
}

const redisStore: LeaseStore = {
    async acquire(key, token, ttl) {
        if (redis.status !== 'ready') throw new Error('Maintenance lease Redis is unavailable');
        return await redis.set(key, token, 'PX', ttl, 'NX') === 'OK';
    },
    async renew(key, token, ttl) { return Number(await redis.eval(RENEW, 1, key, token, ttl)) === 1; },
    async release(key, token) { await redis.eval(RELEASE, 1, key, token); },
};

/** A renewable advisory lease. Tasks must remain idempotent if a lease is lost. */
export async function runWithJobLease<T>(key: string, task: () => Promise<T>, options: {
    store?: LeaseStore; ttlMs?: number;
} = {}): Promise<{ acquired: false } | { acquired: true; value: T }> {
    const store = options.store ?? redisStore;
    const ttl = options.ttlMs ?? 120000;
    if (!Number.isSafeInteger(ttl) || ttl < 300) throw new RangeError('Invalid lease TTL');
    const token = randomUUID();
    if (!await store.acquire(key, token, ttl)) return { acquired: false };
    let renewal: Promise<void> | null = null;
    let lost = false;
    const timer = setInterval(() => {
        if (renewal || lost) return;
        renewal = store.renew(key, token, ttl).then(ok => { if (!ok) lost = true; }, () => { lost = true; })
            .finally(() => { renewal = null; });
    }, Math.floor(ttl / 3));
    timer.unref();
    try {
        const value = await task();
        clearInterval(timer);
        if (renewal) await renewal;
        if (lost) throw new Error('Maintenance lease lost during execution');
        return { acquired: true, value };
    } finally {
        clearInterval(timer);
        if (renewal) await renewal;
        await store.release(key, token).catch(() => undefined);
    }
}
