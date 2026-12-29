import { PrismaClient } from '@prisma/client';
import path from 'node:path';

const usesD1 = process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';

function createD1PrismaClient(): PrismaClient {
    // Loaded only for D1 deployments. The generated client is built separately.
    // D1 runtime is loaded only when the D1 provider is selected.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
        createD1Client: (config: { accountId?: string; databaseId?: string; token?: string }) => PrismaClient;
    };
    return runtime.createD1Client({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: process.env.CLOUDFLARE_DATABASE_ID,
        token: process.env.CLOUDFLARE_D1_TOKEN,
    });
}

const globalForPrisma = globalThis as unknown as {
    prismaProxy: PrismaClient | undefined;
    prismaActiveClient: PrismaClient | undefined;
};

function createPrismaClient(url?: string): PrismaClient {
    if (usesD1) return createD1PrismaClient();
    return new PrismaClient({
        log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
        ...(url ? { datasources: { db: { url } } } : {}),
    });
}

function normalizeUrl(url: string): string {
    try {
        return new URL(url).toString();
    } catch {
        return url;
    }
}

function unique(values: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values) {
        const normalized = normalizeUrl(value);
        if (!seen.has(normalized)) {
            seen.add(normalized);
            result.push(normalized);
        }
    }
    return result;
}

function getConfiguredUrls(): { primary?: string; fallback?: string; alternates: string[] } {
    const primary = process.env.DATABASE_URL?.trim() || undefined;
    const fallback =
        process.env.DATABASE_URL_FALLBACK?.trim() ||
        process.env.DATABASE_URL_EXTERNAL?.trim() ||
        undefined;
    const alternates = String(process.env.DATABASE_URL_ALTERNATES || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

    return { primary, fallback, alternates };
}

function buildConnectionCandidates(): string[] {
    const { primary, fallback, alternates } = getConfiguredUrls();
    const configured = [primary, fallback, ...alternates].filter(Boolean) as string[];
    return unique(configured);
}

let activeDatabaseUrl = process.env.DATABASE_URL
    ? normalizeUrl(process.env.DATABASE_URL)
    : undefined;
let activeClient = globalForPrisma.prismaActiveClient ?? createPrismaClient(activeDatabaseUrl);

const prismaProxy =
    globalForPrisma.prismaProxy ??
    (new Proxy({} as PrismaClient, {
        get(_target, prop: PropertyKey) {
            const value = (activeClient as unknown as Record<PropertyKey, unknown>)[prop];
            return typeof value === 'function'
                ? (value as (...args: unknown[]) => unknown).bind(activeClient)
                : value;
        },
        set(_target, prop: PropertyKey, value: unknown) {
            (activeClient as unknown as Record<PropertyKey, unknown>)[prop] = value;
            return true;
        },
    }) as PrismaClient);

if (process.env.NODE_ENV !== 'production') {
    globalForPrisma.prismaProxy = prismaProxy;
    globalForPrisma.prismaActiveClient = activeClient;
}

export const prisma = prismaProxy;

function summarizeDatabaseUrl(url: string): string {
    try {
        const parsed = new URL(url);
        return `${parsed.username || '(user)'}@${parsed.hostname}:${parsed.port || '5432'}`;
    } catch {
        return 'unknown';
    }
}

export function getActiveDatabaseTarget(): string {
    if (usesD1) return 'Cloudflare D1';
    return activeDatabaseUrl ? summarizeDatabaseUrl(activeDatabaseUrl) : 'unknown';
}

export function getDatabaseCandidatesPreview(): string[] {
    if (usesD1) return ['Cloudflare D1'];
    return buildConnectionCandidates().map((url) => summarizeDatabaseUrl(url));
}

export async function connectPrismaWithFallback(): Promise<'primary' | 'fallback' | 'alternate'> {
    if (usesD1) {
        await activeClient.$connect();
        const rows = await activeClient.$queryRaw<Array<{ revision: number }>>`
            SELECT revision FROM _zynclick_revision WHERE table_name = 'users'
        `;
        if (rows.length !== 1) throw new Error('D1 revision migration is required');
        return 'primary';
    }
    const { primary, fallback } = getConfiguredUrls();
    const primaryNormalized = primary ? normalizeUrl(primary) : '';
    const fallbackNormalized = fallback ? normalizeUrl(fallback) : '';
    const candidates = buildConnectionCandidates();
    let lastError: unknown;

    if (candidates.length === 0) {
        throw new Error('No database URL configured. Set DATABASE_URL in environment.');
    }

    for (const candidate of candidates) {
        try {
            if (candidate !== activeDatabaseUrl) {
                try {
                    await activeClient.$disconnect();
                } catch {
                    // Ignore disconnect failures while switching target.
                }

                activeClient = createPrismaClient(candidate);
                activeDatabaseUrl = candidate;

                if (process.env.NODE_ENV !== 'production') {
                    globalForPrisma.prismaActiveClient = activeClient;
                }
            }

            await activeClient.$connect();
            if (candidate === primaryNormalized) {
                return 'primary';
            }
            if (candidate === fallbackNormalized) {
                return 'fallback';
            }
            return 'alternate';
        } catch (err) {
            lastError = err;
        }
    }

    throw lastError;
}

export default prisma;
