import prisma from '../lib/prisma';
import { redis } from '../lib/redis';
import { checkUploadStorage } from './upload-storage.service';
import { Prisma } from '@prisma/client';
import { targetedQuery } from '../lib/targeted-query';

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
    schema: 'current' | 'missing' | 'unknown';
    redis: 'connected' | 'unavailable';
    redis_required: boolean;
    upload_storage: 'local' | 'connected' | 'unavailable';
};

type DatabaseProbe = { connected: boolean; schema: Readiness['schema'] };
let databaseProbe: Promise<DatabaseProbe> | null = null;

async function checkRequiredTriggers(): Promise<boolean> {
    const d1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';
    const rows = d1
        ? await targetedQuery<{ name: string }>(Prisma.sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND
            ((name = 'zynclick_conversion_webhook' AND tbl_name = 'conversions') OR
             (name IN ('support_article_revision_created', 'support_article_revision_updated') AND tbl_name = 'support_articles'))`)
        : await prisma.$queryRaw<Array<{ name: string }>>`SELECT tgname::text AS name FROM pg_trigger WHERE NOT tgisinternal
            AND tgenabled IN ('O', 'A') AND
            ((tgname = 'zynclick_conversion_webhook' AND tgrelid = to_regclass('conversions')) OR
             (tgname = 'support_article_revision_capture' AND tgrelid = to_regclass('support_articles')))`;
    return rows.length === (d1 ? 3 : 2);
}

function sharedDatabaseProbe(): Promise<DatabaseProbe> {
    if (!databaseProbe) {
        databaseProbe = (async (): Promise<DatabaseProbe> => {
            try {
                return { connected: true, schema: await checkRequiredTriggers() ? 'current' : 'missing' };
            } catch {
                try {
                    await prisma.$queryRaw`SELECT 1`;
                    return { connected: true, schema: 'unknown' };
                } catch {
                    return { connected: false, schema: 'unknown' };
                }
            }
        })()
            .finally(() => { databaseProbe = null; });
    }
    return databaseProbe;
}

async function checkDatabase(): Promise<DatabaseProbe> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            sharedDatabaseProbe(),
            new Promise<DatabaseProbe>((resolve) => {
                timer = setTimeout(() => resolve({ connected: false, schema: 'unknown' }), timeoutMs);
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
        const [probe, uploadStorage] = await Promise.all([
            databaseInitialized ? checkDatabase() : Promise.resolve<DatabaseProbe>({ connected: false, schema: 'unknown' }),
            checkUploadStorage(),
        ]);
        const redisReady = redis.status === 'ready';
        const value: Readiness = {
            ready: probe.connected && probe.schema === 'current' && (!requireRedis || redisReady) && uploadStorage !== 'unavailable',
            database: probe.connected ? 'connected' : 'unavailable',
            schema: probe.schema,
            redis: redisReady ? 'connected' : 'unavailable',
            redis_required: requireRedis,
            upload_storage: uploadStorage,
        };
        cached = { at: Date.now(), value };
        return value;
    })().finally(() => { inFlight = null; });
    return inFlight;
}
