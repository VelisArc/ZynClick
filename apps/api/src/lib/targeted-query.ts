import path from 'node:path';
import { Prisma } from '@prisma/client';
import prisma from './prisma';

/** Execute a parameterized statement returning rows without D1's table-snapshot write adapter. */
export async function targetedQuery<T>(sql: Prisma.Sql): Promise<T[]> {
    if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() !== 'd1') return prisma.$queryRaw<T[]>(sql);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
        createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
            (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
    };
    const batch = runtime.createTransport({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: process.env.CLOUDFLARE_DATABASE_ID, token: process.env.CLOUDFLARE_D1_TOKEN });
    const [rows] = await batch([{ sql: sql.sql, params: sql.values.map(v =>
        v instanceof Date ? v.toISOString() : typeof v === 'boolean' ? Number(v) : v) }]);
    return rows as T[];
}
