import prisma from '../lib/prisma';
import { redis } from '../lib/redis';
import { checkUploadStorage } from './upload-storage.service';

const timeoutMs = (() => {
    const value = Number(process.env.READINESS_TIMEOUT_MS);
    return Number.isSafeInteger(value) && value >= 100 && value <= 30000 ? value : 2000;
})();
const requireRedis = String(process.env.REQUIRE_REDIS_FOR_READINESS || 'false').toLowerCase() === 'true';
const cacheMs = (() => {
    const value = Number(process.env.READINESS_CACHE_MS);
    return Number.isSafeInteger(value) && value >= 250 && value <= 30000 ? value : 2000;
})();
let inFlight: Promise<Readiness> | null = null;
let cached: { at: number; value: Readiness } | null = null;

type Readiness = {
    ready: boolean;
    database: 'connected' | 'unavailable';
    redis: 'connected' | 'unavailable';
    redis_required: boolean;
    upload_storage: 'local' | 'connected' | 'unavailable';
};

let databaseProbe: Promise<boolean> | null = null;

function sharedDatabaseProbe(): Promise<boolean> {
    if (!databaseProbe) {
        databaseProbe = prisma.$queryRaw`SELECT 1`.then(() => true, () => false)
            .finally(() => { databaseProbe = null; });
    }
    return databaseProbe;
}

async function checkDatabase(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            sharedDatabaseProbe(),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), timeoutMs);
                timer.unref();
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** Coalesce probes so monitoring traffic cannot create a database query per request. */
export function getReadiness(databaseInitialized: boolean): Promise<Readiness> {
    if (cached && Date.now() - cached.at < cacheMs) return Promise.resolve(cached.value);
    if (inFlight) return inFlight;
    inFlight = (async () => {
        const [database, uploadStorage] = await Promise.all([
            databaseInitialized ? checkDatabase() : Promise.resolve(false),
            checkUploadStorage(),
        ]);
        const redisReady = redis.status === 'ready';
        const value: Readiness = {
            ready: database && (!requireRedis || redisReady) && uploadStorage !== 'unavailable',
            database: database ? 'connected' : 'unavailable',
            redis: redisReady ? 'connected' : 'unavailable',
            redis_required: requireRedis,
            upload_storage: uploadStorage,
        };
        cached = { at: Date.now(), value };
        return value;
    })().finally(() => { inFlight = null; });
    return inFlight;
}
