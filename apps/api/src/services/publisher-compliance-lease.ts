import { randomUUID } from 'node:crypto';
import { redis } from '../lib/redis';

const leaseMs = 180000;
const renew = `if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
const release = `if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1]) end return 0`;

/** Coordinate scheduled scans across replicas. Database revision checks remain authoritative. */
export async function withPublisherComplianceLease<T>(id: string, run: () => Promise<T>):
    Promise<{ skipped: true } | { skipped: false; result: T; coordinated: boolean }> {
    if (redis.status !== 'ready') return { skipped: false, result: await run(), coordinated: false };
    const key = 'publisher:compliance:lease:' + id;
    const token = randomUUID();
    let acquired: string | null;
    try {
        acquired = await redis.set(key, token, 'PX', leaseMs, 'NX');
    } catch {
        return { skipped: false, result: await run(), coordinated: false };
    }
    if (acquired !== 'OK') return { skipped: true };
    let coordinated = true;
    const timer = setInterval(() => {
        void redis.eval(renew, 1, key, token, leaseMs).then(value => {
            if (value !== 1) coordinated = false;
        }).catch(() => { coordinated = false; });
    }, leaseMs / 3);
    timer.unref();
    try {
        const result = await run();
        return { skipped: false, result, coordinated };
    } finally {
        clearInterval(timer);
        await redis.eval(release, 1, key, token).catch(() => {});
    }
}
