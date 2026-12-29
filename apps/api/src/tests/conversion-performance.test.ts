import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Prisma, PrismaClient } from '@prisma/client';
import { conversionPerformanceCsv, conversionPerformanceWindow, getConversionPerformance } from '../services/conversion-performance.service';

test('performance windows include the current UTC day and reject invalid lengths', () => {
    const now = new Date('2026-12-29T18:25:00Z');
    assert.equal(conversionPerformanceWindow(2, now).start.toISOString(), '2026-12-28T00:00:00.000Z');
    for (const days of [0, 91, 1.5, NaN]) assert.throws(() => conversionPerformanceWindow(days, now), RangeError);
});

test('D1 cohort report aggregates mixed timestamps without multiplying clicks or spend', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const original = process.env.DATABASE_PROVIDER;
    process.env.DATABASE_PROVIDER = 'd1';
    try {
        sqlite.exec(`
            CREATE TABLE impressions (campaign_id TEXT, created_at, billed_amount REAL);
            CREATE TABLE clicks (id TEXT, campaign_id TEXT, created_at, billed_amount REAL);
            CREATE TABLE conversions (campaign_id TEXT, click_id TEXT, created_at, value_minor INTEGER);
        `);
        const ms = (s: string) => new Date(s).getTime();
        sqlite.prepare('INSERT INTO impressions VALUES (?, ?, ?)').run('campaign', ms('2026-12-28T02:00:00Z'), 1.25);
        const click = sqlite.prepare('INSERT INTO clicks VALUES (?, ?, ?, ?)');
        click.run('a', 'campaign', '2026-12-28T03:00:00Z', 2);
        click.run('b', 'campaign', ms('2026-12-29T01:00:00Z'), 3);
        click.run('other', 'other', '2026-12-28T03:00:00Z', 999);
        const conversion = sqlite.prepare('INSERT INTO conversions VALUES (?, ?, ?, ?)');
        conversion.run('campaign', 'a', '2026-12-29T01:00:00Z', 1000);
        conversion.run('campaign', 'a', ms('2026-12-29T02:00:00Z'), 2000);
        conversion.run('campaign', 'b', '2026-12-30T00:00:00Z', 9999);
        const db = {
            campaign: { findFirst: async ({ where }: { where: { id: string; advertiser_id: string } }) =>
                where.id === 'campaign' && where.advertiser_id === 'owner' ? { id: 'campaign', title: 'Test' } : null },
            $queryRaw: async (query: Prisma.Sql) => sqlite.prepare(query.sql).all(...query.values as SQLInputValue[]),
        } as unknown as PrismaClient;
        const now = new Date('2026-12-29T12:00:00Z');
        await assert.rejects(getConversionPerformance('other', 'campaign', 2, now, db), /Campaign not found/);
        const report = await getConversionPerformance('owner', 'campaign', 2, now, db);
        assert.equal(report.totals.clicks, 2);
        assert.equal(report.totals.convertedClicks, 1);
        assert.equal(report.totals.conversions, 2);
        assert.equal(report.totals.spendMinor, 625);
        assert.equal(report.totals.valueMinor, 3000);
        assert.equal(report.totals.conversionRatePercent, 50);
        assert.equal(report.totals.returnOnAdSpend, 4.8);
        assert.equal(report.daily[0].conversions, 2);
        assert.equal(report.daily[1].costPerConversionMinor, null);
        assert.match(conversionPerformanceCsv(report), /2026-12-28,1,1,2,1,325,3000/);
    } finally {
        sqlite.close();
        if (original === undefined) delete process.env.DATABASE_PROVIDER;
        else process.env.DATABASE_PROVIDER = original;
    }
});
