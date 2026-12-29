import test from 'node:test';
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { nextDailySpend, reserveCampaignCharge, utcSpendDay } from '../services/campaign-daily-spend.service';

test('daily spend uses UTC boundaries and six-decimal billing precision', () => {
    const day = utcSpendDay(new Date('2026-12-29T23:59:59-05:00'));
    assert.equal(day.key, '2026-12-30');
    assert.equal(day.end.toISOString(), '2026-12-31T00:00:00.000Z');
    assert.equal(nextDailySpend(0.1, 0.2, 0.3), 0.3);
    assert.equal(nextDailySpend(0.1, 0.200001, 0.3), null);
    assert.equal(nextDailySpend(0, -1, null), null);
    assert.equal(nextDailySpend(0, NaN, null), null);
});

test('reservation guards the observed balance, limit and daily counter', async () => {
    const now = new Date('2026-12-29T12:00:00Z');
    const state = { status: 'ACTIVE', spent: 10, budget: 100, daily_spend_limit: 5,
        daily_spend_day: '2026-12-29', daily_spend_amount: 4 };
    let update: any;
    const tx = { campaign: {
        findUnique: async () => state,
        updateMany: async (input: unknown) => { update = input; return { count: 1 }; },
    } } as unknown as Prisma.TransactionClient;
    assert.equal(await reserveCampaignCharge(tx, 'campaign', 1, now, null), true);
    assert.equal(update.where.spent, 10);
    assert.equal(update.where.daily_spend_limit, 5);
    assert.equal(update.where.daily_spend_amount, 4);
    assert.equal(update.data.daily_spend_amount, 5);
    assert.equal(await reserveCampaignCharge(tx, 'campaign', 1.01, now, null), false);
    state.daily_spend_day = '2026-12-28';
    await assert.rejects(reserveCampaignCharge(tx, 'campaign', 1, now, { spent: 9, amount: 0 }));
    assert.equal(await reserveCampaignCharge(tx, 'campaign', 1, now, { spent: 10, amount: 2 }), true);
    assert.equal(update.data.daily_spend_amount, 3);
});
