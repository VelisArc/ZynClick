import Redis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const REDIS_CONNECT_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.REDIS_CONNECT_TIMEOUT_MS || '5000', 10) || 5000,
    500
);
const REDIS_COMMAND_TIMEOUT_MS = Math.max(
    Number.parseInt(process.env.REDIS_COMMAND_TIMEOUT_MS || '2500', 10) || 2500,
    250
);
const REDIS_MAX_RETRIES_PER_REQUEST = Math.max(
    Number.parseInt(process.env.REDIS_MAX_RETRIES_PER_REQUEST || '2', 10) || 2,
    0
);
const REDIS_URL_REQUIRES_TLS = REDIS_URL.startsWith('rediss://');
const REDIS_TLS_FLAG = String(process.env.REDIS_TLS || 'false').toLowerCase() === 'true';
const REDIS_TLS =
    process.env.REDIS_TLS !== undefined ? REDIS_TLS_FLAG || REDIS_URL_REQUIRES_TLS : REDIS_URL_REQUIRES_TLS;
const REDIS_TLS_REJECT_UNAUTHORIZED =
    String(process.env.REDIS_TLS_REJECT_UNAUTHORIZED || 'true').toLowerCase() === 'true';

export const redis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: REDIS_MAX_RETRIES_PER_REQUEST,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
    enableAutoPipelining: true,
    autoResubscribe: true,
    autoResendUnfulfilledCommands: false,
    lazyConnect: true,
    ...(REDIS_TLS && {
        tls: {
            rejectUnauthorized: REDIS_TLS_REJECT_UNAUTHORIZED,
        },
    }),
    retryStrategy(times: number) {
        if (times > 5) {
            return null;
        }

        return Math.min(times * 200, 2000);
    },
});

let lastRedisError = '';

redis.on('ready', () => {
    lastRedisError = '';
});

function isRedisReady(): boolean {
    return redis.status === 'ready';
}

function isExpectedTransientRedisError(message: string): boolean {
    const normalized = message.toLowerCase();
    return (
        normalized.includes('unknown error') ||
        normalized.includes('connection is closed') ||
        normalized.includes('etimedout') ||
        normalized.includes('econnrefused') ||
        normalized.includes('read etimedout') ||
        normalized.includes('ecconnreset') ||
        normalized.includes('econnreset') ||
        normalized.includes('socket closed unexpectedly')
    );
}

redis.on('error', (err: Error) => {
    const message = err.message || 'unknown error';
    if (message === lastRedisError || isExpectedTransientRedisError(message)) {
        return;
    }

    if (process.env.NODE_ENV === 'development') {
        console.warn('Redis error:', message);
    }

    lastRedisError = message;
});

const DEFAULT_TTL = 300;

export async function getCache<T>(key: string): Promise<T | null> {
    if (!isRedisReady()) {
        return null;
    }
    try {
        const data = await redis.get(key);
        return data ? (JSON.parse(data) as T) : null;
    } catch {
        return null;
    }
}

export async function setCache(
    key: string,
    value: unknown,
    ttl: number = DEFAULT_TTL
): Promise<void> {
    if (!isRedisReady()) {
        return;
    }
    try {
        await redis.set(key, JSON.stringify(value), 'EX', ttl);
    } catch {
        // Ignore cache write failures.
    }
}

export async function deleteCache(key: string): Promise<void> {
    if (!isRedisReady()) {
        return;
    }
    try {
        await redis.del(key);
    } catch {
        // Ignore cache delete failures.
    }
}

async function scanPattern(pattern: string): Promise<string[]> {
    if (!isRedisReady()) {
        return [];
    }
    const keys: string[] = [];
    let cursor = '0';

    do {
        const [nextCursor, chunk] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', '200');
        cursor = nextCursor;
        keys.push(...chunk);
    } while (cursor !== '0');

    return keys;
}

export async function deleteCachePattern(pattern: string): Promise<void> {
    if (!isRedisReady()) {
        return;
    }
    try {
        const keys = await scanPattern(pattern);
        if (keys.length > 0) {
            await redis.del(...keys);
        }
    } catch {
        // Ignore cache delete failures.
    }
}

/** Report whether invalidation actually completed, including Redis outages. */
export async function invalidateCacheStrict(keys: string[], patterns: string[]): Promise<boolean> {
    if (!isRedisReady()) return false;
    try {
        for (const key of keys) await redis.del(key);
        for (const pattern of patterns) {
            const matches = await scanPattern(pattern);
            for (let i = 0; i < matches.length; i += 200) await redis.del(...matches.slice(i, i + 200));
        }
        return true;
    } catch { return false; }
}

export default redis;
