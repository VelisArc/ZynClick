import { FastifyReply, FastifyRequest } from 'fastify';
import prisma from '../lib/prisma';
import { redis } from '../lib/redis';
import { getClientIP } from '../utils/helpers';

const MAX_REQUESTS = Number.parseInt(process.env.RATE_LIMIT_MAX || '120', 10);
const WINDOW_MS = Number.parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10);
const WINDOW_SECONDS = Math.ceil(WINDOW_MS / 1000);
const AD_RATE_LIMIT_MAX = Number.parseInt(process.env.AD_RATE_LIMIT_MAX || '30', 10);
const AD_RATE_LIMIT_WINDOW_SECONDS = Number.parseInt(
    process.env.AD_RATE_LIMIT_WINDOW_SECONDS || '10',
    10
);

function ensurePositive(value: number, fallback: number) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

const SAFE_MAX_REQUESTS = ensurePositive(MAX_REQUESTS, 120);
const SAFE_WINDOW_SECONDS = ensurePositive(WINDOW_SECONDS, 60);
const SAFE_AD_RATE_LIMIT_MAX = Number.isFinite(AD_RATE_LIMIT_MAX)
    ? Math.floor(AD_RATE_LIMIT_MAX)
    : 30;
const SAFE_AD_RATE_LIMIT_WINDOW_SECONDS = ensurePositive(AD_RATE_LIMIT_WINDOW_SECONDS, 10);
const FAIL_CLOSED_BAN_CHECK =
    String(process.env.FAIL_CLOSED_BAN_CHECK || process.env.NODE_ENV === 'production')
        .toLowerCase()
        .trim() === 'true';

type BucketState = {
    count: number;
    resetAt: number;
};

const memoryRateBuckets = new Map<string, BucketState>();
const memoryAdRateBuckets = new Map<string, BucketState>();

function consumeMemoryBucket(
    map: Map<string, BucketState>,
    key: string,
    windowSeconds: number
): { count: number; reset: number } {
    const now = Date.now();
    const existing = map.get(key);
    if (!existing || existing.resetAt <= now) {
        const next: BucketState = {
            count: 1,
            resetAt: now + windowSeconds * 1000,
        };
        map.set(key, next);
        return { count: next.count, reset: windowSeconds };
    }

    existing.count += 1;
    map.set(key, existing);
    const reset = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { count: existing.count, reset };
}

export async function rateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ip = getClientIP(request);
    const key = `rate_limit:${ip}`;

    try {
        const current = await redis.incr(key);

        if (current === 1) {
            await redis.expire(key, SAFE_WINDOW_SECONDS);
        }

        reply.header('X-RateLimit-Limit', SAFE_MAX_REQUESTS);
        reply.header('X-RateLimit-Remaining', Math.max(0, SAFE_MAX_REQUESTS - current));

        if (current > SAFE_MAX_REQUESTS) {
            const ttl = await redis.ttl(key);
            const reset = ttl > 0 ? ttl : SAFE_WINDOW_SECONDS;

            reply.header('X-RateLimit-Reset', reset);
            reply.header('Retry-After', reset);
            reply.status(429).send({
                success: false,
                message: 'Too many requests. Please try again later.',
                retryAfter: reset,
            });
            return;
        }
    } catch {
        const fallback = consumeMemoryBucket(memoryRateBuckets, key, SAFE_WINDOW_SECONDS);
        reply.header('X-RateLimit-Limit', SAFE_MAX_REQUESTS);
        reply.header('X-RateLimit-Remaining', Math.max(0, SAFE_MAX_REQUESTS - fallback.count));

        if (fallback.count > SAFE_MAX_REQUESTS) {
            reply.header('X-RateLimit-Reset', fallback.reset);
            reply.header('Retry-After', fallback.reset);
            reply.status(429).send({
                success: false,
                message: 'Too many requests. Please try again later.',
                retryAfter: fallback.reset,
            });
            return;
        }
    }
}

export async function adServeRateLimit(
    request: FastifyRequest,
    reply: FastifyReply
): Promise<void> {
    if (SAFE_AD_RATE_LIMIT_MAX <= 0) {
        return;
    }

    const ip = getClientIP(request);
    const key = `ad_rate:${ip}`;

    try {
        const current = await redis.incr(key);

        if (current === 1) {
            await redis.expire(key, SAFE_AD_RATE_LIMIT_WINDOW_SECONDS);
        }

        if (current > SAFE_AD_RATE_LIMIT_MAX) {
            reply.status(429).send({
                success: false,
                message: 'Ad request rate limit exceeded.',
            });
            return;
        }
    } catch {
        const fallback = consumeMemoryBucket(memoryAdRateBuckets, key, SAFE_AD_RATE_LIMIT_WINDOW_SECONDS);
        if (fallback.count > SAFE_AD_RATE_LIMIT_MAX) {
            reply.status(429).send({
                success: false,
                message: 'Ad request rate limit exceeded.',
            });
            return;
        }
    }
}

export async function checkBannedIP(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ip = getClientIP(request);
    const key = `banned_ip:${ip}`;

    try {
        const cached = await redis.get(key);
        if (cached) {
            reply.status(403).send({
                success: false,
                message: 'Access denied.',
            });
            return;
        }
    } catch {
        // Ignore cache failures and continue with DB check.
    }

    try {
        const bannedInDb = await prisma.bannedIP.findUnique({ where: { ip } });
        if (!bannedInDb) {
            return;
        }

        try {
            await redis.set(key, '1');
        } catch {
            // Ignore cache write failures.
        }

        reply.status(403).send({
            success: false,
            message: 'Access denied.',
        });
        return;
    } catch {
        if (FAIL_CLOSED_BAN_CHECK) {
            reply.status(503).send({
                success: false,
                message: 'Access control check unavailable. Please retry shortly.',
            });
            return;
        }
    }
}
