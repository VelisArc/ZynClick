import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ACCOUNT_EXPORT_SECTIONS, exportAccountSection } from '../services/account-export.service';
import prisma from '../lib/prisma';

test('every export is scoped to the account and uses an explicit projection', async () => {
    const calls: Array<{ model: string; args: any }> = [];
    const models = ['user', 'campaign', 'publisher', 'adUnit', 'paymentTransaction',
        'paymentMethod', 'supportTicket', 'supportMessage', 'conversion', 'conversionKey', 'webhookEndpoint',
        'webhookDelivery', 'supportArticleFeedback', 'auditLog'];
    const db = Object.fromEntries(models.map(model => [model, {
        findMany: async (args: unknown) => { calls.push({ model, args }); return []; },
    }])) as unknown as typeof prisma;
    for (const section of ACCOUNT_EXPORT_SECTIONS) await exportAccountSection('owner', section, 10, undefined, db);
    assert.equal(calls.length, models.length);
    for (const { model, args } of calls) {
        const scope = args.where;
        const owner = scope.id ?? scope.advertiser_id ?? scope.user_id ?? scope.actor_user_id ??
            scope.publisher?.user_id ?? scope.ticket?.user_id ?? scope.campaign?.advertiser_id ?? scope.endpoint?.user_id;
        assert.equal(owner, 'owner', model);
        assert.ok(args.select, model);
        for (const secret of ['password_hash', 'recovery_key_hash', 'integration_code', 'verification_token',
            'provider_signature', 'code_snippet', 'upi_id', 'secret_hash', 'secret_ciphertext']) assert.equal(args.select[secret], undefined, model);
    }
});

test('export pages use an exclusive cursor and reject invalid limits', async () => {
    const db = { campaign: { findMany: async (args: any) => {
        assert.deepEqual(args.where, { advertiser_id: 'owner', id: { gt: 'a' } });
        return [{ id: 'b' }, { id: 'c' }];
    } } } as unknown as typeof prisma;
    const page = await exportAccountSection('owner', 'campaigns', 1, 'a', db);
    assert.equal(page.next_cursor, 'b');
    assert.deepEqual(page.rows, [{ id: 'b' }]);
    await assert.rejects(exportAccountSection('owner', 'campaigns', 0, undefined, db), RangeError);
});
