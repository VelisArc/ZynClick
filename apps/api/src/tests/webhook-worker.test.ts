import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { encryptWebhookSecret } from '../lib/conversion-webhook';
import { deliverConversionWebhooks } from '../services/conversion-webhook.service';

test('concurrent workers claim once and retry transient failures with a stable delivery ID', async () => {
    const previous = process.env.WEBHOOK_ENCRYPTION_KEY;
    process.env.WEBHOOK_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    try {
        const row = { id: 'delivery', status: 'PENDING', attempts: 0, lease_token: null as string | null,
            lease_until: null as Date | null, next_attempt_at: null as Date | null, delivered_at: null as Date | null,
            last_error: null as string | null,
            endpoint: { enabled: true, url: 'https://example.com/hook', secret_ciphertext: encryptWebhookSecret('secret') },
            conversion: { id: 'c', campaign_id: 'p', click_id: 'click', external_id: 'order',
                value_minor: 100, created_at: new Date('2026-01-01T00:00:00Z') } };
        const db = { webhookDelivery: {
            findMany: async () => ['PENDING', 'RETRY'].includes(row.status)
                ? [{ id: row.id, status: row.status, attempts: row.attempts, lease_token: row.lease_token }] : [],
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                if (where.id !== row.id || where.status !== row.status ||
                    ('lease_token' in where && where.lease_token !== row.lease_token) ||
                    ('attempts' in where && where.attempts !== row.attempts)) return { count: 0 };
                for (const [key, value] of Object.entries(data)) {
                    if (key === 'attempts' && typeof value === 'object' && value !== null && 'increment' in value) {
                        row.attempts += Number(value.increment);
                    } else (row as unknown as Record<string, unknown>)[key] = value;
                }
                return { count: 1 };
            },
            findFirst: async () => ({ ...row }),
        } } as unknown as PrismaClient;
        const ids: string[] = [];
        const send = async (_url: string, _secret: string, id: string) => { ids.push(id); return ids.length === 1 ? 503 : 204; };
        await Promise.all([deliverConversionWebhooks({ db, send }), deliverConversionWebhooks({ db, send })]);
        assert.equal(ids.length, 1);
        assert.equal(row.status, 'RETRY');
        assert.equal(row.attempts, 1);
        assert.ok(row.next_attempt_at);
        await deliverConversionWebhooks({ db, send });
        assert.equal(row.status, 'DELIVERED');
        assert.deepEqual(ids, ['delivery', 'delivery']);
    } finally {
        if (previous === undefined) delete process.env.WEBHOOK_ENCRYPTION_KEY;
        else process.env.WEBHOOK_ENCRYPTION_KEY = previous;
    }
});
