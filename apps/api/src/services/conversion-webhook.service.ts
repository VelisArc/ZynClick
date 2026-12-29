import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, type PrismaClient } from '@prisma/client';
import prisma from '../lib/prisma';
import {
    assertWebhookEncryptionConfigured, createWebhookSecret, decryptWebhookSecret, encryptWebhookSecret, resolveWebhookUrl,
    sendConversionWebhook, WebhookConfigurationError,
} from '../lib/conversion-webhook';

export class WebhookError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}

const endpointFields = { id: true, url: true, enabled: true, created_at: true, updated_at: true } as const;
const deliveryFields = {
    id: true, conversion_id: true, status: true, attempts: true, next_attempt_at: true,
    last_error: true, delivered_at: true, created_at: true,
} as const;

function usesD1() { return process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1'; }
async function d1Query(sql: Prisma.Sql): Promise<Array<Record<string, unknown>>> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
        createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
            (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
    };
    const batch = runtime.createTransport({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: process.env.CLOUDFLARE_DATABASE_ID, token: process.env.CLOUDFLARE_D1_TOKEN });
    const [rows] = await batch([{ sql: sql.sql, params: sql.values.map(v =>
        v instanceof Date ? v.toISOString() : typeof v === 'boolean' ? Number(v) : v) }]);
    return rows;
}
async function assertOutboxInstalled() {
    const rows = usesD1()
        ? await d1Query(Prisma.sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'zynclick_conversion_webhook'`)
        : await prisma.$queryRaw<Array<{ name: string }>>`SELECT tgname::text AS name FROM pg_trigger
            WHERE tgname = 'zynclick_conversion_webhook' AND tgrelid = 'conversions'::regclass AND tgenabled IN ('O', 'A')`;
    if (!rows.length) throw new WebhookError(503, 'Webhook outbox migration is not installed');
}

type DeliveryGuard = { id: string; status: string; lease_token?: string | null; attempts?: number };
type DeliveryUpdate = {
    status?: string; attempts?: number | { increment: number }; lease_token?: string | null;
    lease_until?: Date | null; next_attempt_at?: Date | null; last_error?: string | null; delivered_at?: Date | null;
};
// The D1 transaction adapter snapshots whole tables for writes. Keep queue mutations
// targeted and fenced in the database even when the delivery table is large.
async function updateDelivery(db: PrismaClient, where: DeliveryGuard, data: DeliveryUpdate) {
    if (!usesD1() || db !== prisma) return db.webhookDelivery.updateMany({ where, data });
    const assignments = Object.entries(data).map(([key, value]) => {
        if (key === 'attempts' && typeof value === 'object' && value !== null && 'increment' in value) {
            return Prisma.sql`attempts = attempts + ${value.increment}`;
        }
        return Prisma.sql`${Prisma.raw(key)} = ${value}`;
    });
    const guard = Prisma.sql`id = ${where.id} AND status = ${where.status}
        ${where.lease_token === undefined ? Prisma.empty : where.lease_token === null
            ? Prisma.sql`AND lease_token IS NULL` : Prisma.sql`AND lease_token = ${where.lease_token}`}
        ${where.attempts === undefined ? Prisma.empty : Prisma.sql`AND attempts = ${where.attempts}`}`;
    const rows = await d1Query(Prisma.sql`UPDATE webhook_deliveries SET ${Prisma.join(assignments)} WHERE ${guard} RETURNING id`);
    return { count: rows.length };
}

export async function getWebhookEndpoint(userId: string) {
    return prisma.webhookEndpoint.findUnique({ where: { user_id: userId }, select: endpointFields });
}

function publicD1Endpoint(row: Record<string, unknown>) {
    return { id: String(row.id), url: String(row.url), enabled: Boolean(row.enabled),
        created_at: new Date(String(row.created_at)), updated_at: new Date(String(row.updated_at)) };
}
const endpointReturning = Prisma.raw('id, url, enabled, created_at, updated_at');

export async function configureWebhook(userId: string, url: string, enabled: boolean) {
    const existing = await prisma.webhookEndpoint.findUnique({ where: { user_id: userId }, select: { id: true, url: true } });
    // Disabling must remain available during DNS or encryption-key outages.
    if (existing && !enabled && url === existing.url) {
        if (usesD1()) {
            const rows = await d1Query(Prisma.sql`UPDATE webhook_endpoints SET enabled = ${false},
                updated_at = ${new Date()} WHERE id = ${existing.id} AND user_id = ${userId} RETURNING ${endpointReturning}`);
            if (!rows.length) throw new WebhookError(409, 'Endpoint changed. Refresh and retry.');
            return { endpoint: publicD1Endpoint(rows[0]) };
        }
        const endpoint = await prisma.webhookEndpoint.update({
            where: { id: existing.id, user_id: userId }, data: { enabled: false }, select: endpointFields,
        });
        return { endpoint };
    }
    assertWebhookEncryptionConfigured();
    if (enabled) await assertOutboxInstalled();
    let destination: Awaited<ReturnType<typeof resolveWebhookUrl>>;
    try { destination = await resolveWebhookUrl(url, AbortSignal.timeout(7000)); }
    catch (error) {
        if (error instanceof WebhookConfigurationError) throw new WebhookError(400, error.message);
        throw new WebhookError(422, 'Unable to resolve webhook destination');
    }
    if (existing) {
        if (usesD1()) {
            const rows = await d1Query(Prisma.sql`UPDATE webhook_endpoints SET url = ${destination.url.toString()},
                enabled = ${enabled}, updated_at = ${new Date()} WHERE id = ${existing.id} AND user_id = ${userId}
                RETURNING ${endpointReturning}`);
            if (!rows.length) throw new WebhookError(409, 'Endpoint changed. Refresh and retry.');
            return { endpoint: publicD1Endpoint(rows[0]) };
        }
        const endpoint = await prisma.webhookEndpoint.update({
            where: { id: existing.id }, data: { url: destination.url.toString(), enabled }, select: endpointFields,
        });
        return { endpoint };
    }
    const secret = createWebhookSecret();
    const ciphertext = encryptWebhookSecret(secret);
    if (usesD1()) {
        const now = new Date();
        const rows = await d1Query(Prisma.sql`INSERT INTO webhook_endpoints
            (id, user_id, url, secret_ciphertext, enabled, created_at, updated_at)
            VALUES (${randomUUID()}, ${userId}, ${destination.url.toString()}, ${ciphertext}, ${enabled}, ${now}, ${now})
            ON CONFLICT(user_id) DO NOTHING RETURNING ${endpointReturning}`);
        if (!rows.length) throw new WebhookError(409, 'Endpoint already exists. Refresh and retry.');
        return { endpoint: publicD1Endpoint(rows[0]), secret };
    }
    try {
        const endpoint = await prisma.webhookEndpoint.create({
            data: { user_id: userId, url: destination.url.toString(), enabled, secret_ciphertext: ciphertext },
            select: endpointFields,
        });
        return { endpoint, secret };
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new WebhookError(409, 'Endpoint already exists. Refresh and retry.');
        }
        throw error;
    }
}

export async function rotateWebhookSecret(userId: string) {
    const secret = createWebhookSecret();
    if (usesD1()) {
        const rows = await d1Query(Prisma.sql`UPDATE webhook_endpoints SET secret_ciphertext = ${encryptWebhookSecret(secret)},
            updated_at = ${new Date()} WHERE user_id = ${userId} RETURNING id`);
        if (!rows.length) throw new WebhookError(404, 'Endpoint not found');
        return { secret };
    }
    const result = await prisma.webhookEndpoint.updateMany({
        where: { user_id: userId }, data: { secret_ciphertext: encryptWebhookSecret(secret) },
    });
    if (!result.count) throw new WebhookError(404, 'Endpoint not found');
    return { secret };
}

export async function testWebhook(userId: string) {
    if (process.env.WEBHOOK_DELIVERY_ENABLED?.trim().toLowerCase() === 'false') {
        throw new WebhookError(503, 'Webhook delivery is disabled');
    }
    const endpoint = await prisma.webhookEndpoint.findUnique({ where: { user_id: userId } });
    if (!endpoint) throw new WebhookError(404, 'Endpoint not found');
    const id = randomUUID();
    const body = JSON.stringify({ id, type: 'webhook.test', version: 1, data: {} });
    try {
        const status = await sendConversionWebhook(endpoint.url, decryptWebhookSecret(endpoint.secret_ciphertext), id, body);
        return { status, delivered: status >= 200 && status < 300 };
    } catch {
        throw new WebhookError(502, 'Webhook test delivery failed');
    }
}

export async function listWebhookDeliveries(userId: string, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new WebhookError(400, 'Invalid page size');
    const endpoint = await prisma.webhookEndpoint.findUnique({ where: { user_id: userId }, select: { id: true } });
    if (!endpoint) throw new WebhookError(404, 'Endpoint not found');
    if (cursor && !await prisma.webhookDelivery.findFirst({ where: { id: cursor, endpoint_id: endpoint.id }, select: { id: true } })) {
        throw new WebhookError(400, 'Invalid delivery cursor');
    }
    const rows = await prisma.webhookDelivery.findMany({
        where: { endpoint_id: endpoint.id }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: limit + 1, select: deliveryFields,
    });
    const items = rows.slice(0, limit);
    return { items, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}

export async function replayWebhookDelivery(userId: string, id: string) {
    const endpoint = await prisma.webhookEndpoint.findUnique({ where: { user_id: userId }, select: { id: true } });
    if (!endpoint) throw new WebhookError(404, 'Endpoint not found');
    const owned = await prisma.webhookDelivery.findFirst({ where: { id, endpoint_id: endpoint.id, status: 'DEAD' }, select: { id: true } });
    if (!owned) throw new WebhookError(409, 'Delivery is unavailable or is not dead');
    const changed = await updateDelivery(prisma, { id, status: 'DEAD' }, {
        status: 'PENDING', attempts: 0, next_attempt_at: null, lease_token: null, lease_until: null, last_error: null,
    });
    if (!changed.count) throw new WebhookError(409, 'Delivery is unavailable or is not dead');
    return { id };
}

export const WEBHOOK_MAX_ATTEMPTS = 8;
const leaseMs = 30000;

async function d1Candidates(now: Date, limit: number) {
    const dateValue = (column: string) => Prisma.sql`(CASE WHEN typeof(${Prisma.raw(column)}) IN ('integer','real')
        OR (typeof(${Prisma.raw(column)}) = 'text' AND length(${Prisma.raw(column)}) = 13
            AND ${Prisma.raw(column)} NOT GLOB '*[^0-9]*')
        THEN julianday(CAST(${Prisma.raw(column)} AS REAL) / 1000.0, 'unixepoch')
        ELSE julianday(${Prisma.raw(column)}) END)`;
    const rows = await d1Query(Prisma.sql`SELECT d.id, d.status, d.lease_token, d.attempts
        FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
        WHERE e.enabled = 1 AND (d.status = 'PENDING'
          OR (d.status = 'RETRY' AND ${dateValue('d.next_attempt_at')} <= julianday(${now.toISOString()}))
          OR (d.status = 'PROCESSING' AND ${dateValue('d.lease_until')} <= julianday(${now.toISOString()})))
        ORDER BY ${dateValue('d.created_at')}, d.id LIMIT ${limit}`);
    return rows as Array<{ id: string; status: string; lease_token: string | null; attempts: number }>;
}

export function webhookRetryDelay(attempt: number, random = Math.random()): number {
    return Math.round(Math.min(3600000, 5000 * 2 ** Math.min(10, Math.max(0, attempt - 1))) * (0.5 + random * 0.5));
}

export function webhookPayload(delivery: {
    id: string;
    conversion: { id: string; campaign_id: string; click_id: string; external_id: string; value_minor: number; created_at: Date };
}): string {
    const c = delivery.conversion;
    return JSON.stringify({
        id: delivery.id, type: 'conversion.created', version: 1,
        data: { id: c.id, campaign_id: c.campaign_id, click_id: c.click_id,
            external_id: c.external_id, value_minor: c.value_minor, currency: 'INR', created_at: c.created_at },
    });
}

/** Claims are fenced by the previous lease token and status. A crashed sender can be reclaimed. */
export async function deliverConversionWebhooks(options: {
    db?: PrismaClient;
    send?: typeof sendConversionWebhook;
    limit?: number;
} = {}) {
    if (!options.db && process.env.WEBHOOK_DELIVERY_ENABLED?.trim().toLowerCase() === 'false') {
        return { examined: 0, delivered: 0, failed: 0 };
    }
    if (!options.db && !process.env.WEBHOOK_ENCRYPTION_KEY?.trim()) return { examined: 0, delivered: 0, failed: 0 };
    assertWebhookEncryptionConfigured();
    const db = options.db ?? prisma;
    const send = options.send ?? sendConversionWebhook;
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid delivery batch size');
    const now = new Date();
    const candidates = usesD1() && !options.db ? await d1Candidates(now, limit) : await db.webhookDelivery.findMany({
        where: { endpoint: { enabled: true }, OR: [
            { status: 'PENDING' }, { status: 'RETRY', next_attempt_at: { lte: now } },
            { status: 'PROCESSING', lease_until: { lte: now } },
        ] },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }], take: limit,
        select: { id: true, status: true, lease_token: true, attempts: true },
    });
    let delivered = 0;
    let failed = 0;
    async function processCandidate(candidate: typeof candidates[number]) {
        const token = randomUUID();
        const claimed = await updateDelivery(db,
            { id: candidate.id, status: candidate.status, lease_token: candidate.lease_token, attempts: candidate.attempts },
            { status: 'PROCESSING', lease_token: token, lease_until: new Date(Date.now() + leaseMs), attempts: { increment: 1 } });
        if (!claimed.count) return;
        const row = await db.webhookDelivery.findFirst({
            where: { id: candidate.id, lease_token: token },
            include: { endpoint: true, conversion: true },
        });
        if (!row) return;
        const finish = (data: DeliveryUpdate) =>
            updateDelivery(db, { id: row.id, lease_token: token, status: 'PROCESSING' }, data);
        if (!row.endpoint.enabled) {
            await finish({ status: 'PENDING', attempts: candidate.attempts, lease_token: null, lease_until: null });
            return;
        }
        let error: string;
        let permanent = row.attempts > WEBHOOK_MAX_ATTEMPTS;
        if (permanent) error = 'Attempt limit reached';
        else {
            try {
                const status = await send(row.endpoint.url, decryptWebhookSecret(row.endpoint.secret_ciphertext),
                    row.id, webhookPayload(row));
                if (status >= 200 && status < 300) {
                    const result = await finish({ status: 'DELIVERED', delivered_at: new Date(),
                        next_attempt_at: null, lease_token: null, lease_until: null, last_error: null });
                    if (result.count) delivered++;
                    return;
                }
                error = 'HTTP ' + status;
                permanent = status >= 300 && status < 500 && ![408, 425, 429].includes(status);
            } catch (cause) {
                error = cause instanceof WebhookConfigurationError ? 'Invalid destination or configuration' : 'Delivery failed';
                permanent = cause instanceof WebhookConfigurationError && cause.message !== 'Webhook encryption is not configured';
            }
        }
        const dead = permanent || row.attempts >= WEBHOOK_MAX_ATTEMPTS;
        const result = await finish({
            status: dead ? 'DEAD' : 'RETRY', last_error: error,
            next_attempt_at: dead ? null : new Date(Date.now() + webhookRetryDelay(row.attempts)),
            lease_token: null, lease_until: null,
        });
        if (result.count && dead) failed++;
    }
    // Keep outbound concurrency bounded even when many endpoints are slow.
    for (let i = 0; i < candidates.length; i += 4) {
        await Promise.all(candidates.slice(i, i + 4).map(processCandidate));
    }
    return { examined: candidates.length, delivered, failed };
}
