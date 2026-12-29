import { Role } from '@prisma/client';
import path from 'node:path';
import prisma from '../lib/prisma';
import { conversionCredentialId, createConversionCredential, matchesConversionCredential } from '../lib/conversion-key';
import { ConversionError } from './conversion-attribution.service';

const publicFields = { id: true, name: true, created_at: true, expires_at: true, revoked_at: true } as const;
const d1 = () => process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';

function d1Keys() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
        createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
            (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const keys = require(path.resolve(__dirname, '../../../../deploy/d1/conversion-keys.cjs')) as {
        issueD1ConversionKey: (batch: ReturnType<typeof runtime.createTransport>, key: {
            id: string; userId: string; name: string; hash: string; createdAt: string; expiresAt: string;
        }) => Promise<boolean>;
        revokeD1ConversionKey: (batch: ReturnType<typeof runtime.createTransport>, userId: string, id: string, now: string) => Promise<boolean>;
    };
    const batch = runtime.createTransport({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID, databaseId: process.env.CLOUDFLARE_DATABASE_ID,
        token: process.env.CLOUDFLARE_D1_TOKEN,
    });
    return { keys, batch };
}

export async function issueConversionKey(userId: string, name: string, days: number, now = new Date()) {
    name = name.trim();
    if (!name || name.length > 80 || !Number.isInteger(days) || days < 1 || days > 365) {
        throw new ConversionError(400, 'Invalid key name or expiration');
    }
    const credential = createConversionCredential();
    const expires = new Date(now.getTime() + days * 86400000);
    if (d1()) {
        const { keys, batch } = d1Keys();
        const issued = await keys.issueD1ConversionKey(batch, { id: credential.id, userId, name, hash: credential.hash,
            createdAt: now.toISOString(), expiresAt: expires.toISOString() });
        if (!issued) throw new ConversionError(409, 'Revoke an existing key before creating another');
    } else {
        await prisma.$transaction(async tx => {
            // Serialize key issuance for this account across application instances.
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))::text`;
            const count = await tx.conversionKey.count({ where: { user_id: userId, revoked_at: null } });
            if (count >= 20) throw new ConversionError(409, 'Revoke an existing key before creating another');
            await tx.conversionKey.create({ data: { id: credential.id, user_id: userId, name,
                secret_hash: credential.hash, created_at: now, expires_at: expires } });
        });
    }
    return { id: credential.id, name, created_at: now, expires_at: expires, revoked_at: null, token: credential.token };
}

export async function listConversionKeys(userId: string) {
    const orderBy = [{ created_at: 'desc' as const }, { id: 'desc' as const }];
    const [active, revoked] = await Promise.all([
        prisma.conversionKey.findMany({ where: { user_id: userId, revoked_at: null }, select: publicFields, orderBy, take: 20 }),
        prisma.conversionKey.findMany({ where: { user_id: userId, revoked_at: { not: null } }, select: publicFields, orderBy, take: 80 }),
    ]);
    return [...active, ...revoked];
}

export async function revokeConversionKey(userId: string, id: string, now = new Date()) {
    let found: boolean;
    if (d1()) {
        const { keys, batch } = d1Keys();
        found = await keys.revokeD1ConversionKey(batch, userId, id, now.toISOString());
    } else {
        const result = await prisma.conversionKey.updateMany({ where: { id, user_id: userId, revoked_at: null }, data: { revoked_at: now } });
        found = result.count > 0 || Boolean(await prisma.conversionKey.findFirst({ where: { id, user_id: userId }, select: { id: true } }));
    }
    if (!found) throw new ConversionError(404, 'Key not found');
}

export async function authenticateConversionKey(token: string, now = new Date()) {
    const id = conversionCredentialId(token);
    if (!id) return null;
    const key = await prisma.conversionKey.findUnique({ where: { id }, select: {
        secret_hash: true, expires_at: true, revoked_at: true,
        user: { select: { id: true, email: true, role: true, is_active: true } },
    } });
    if (!key || !matchesConversionCredential(token, key.secret_hash) || key.revoked_at || key.expires_at <= now ||
        !key.user.is_active || (key.user.role !== Role.ADVERTISER && key.user.role !== Role.PUBLISHER)) return null;
    return key.user;
}
