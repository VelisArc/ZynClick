import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Prisma, PrismaClient } from '@prisma/client';
import { getTrafficQualityReport, trafficQualityCsv, trafficQualityWindow } from '../services/traffic-quality.service';

test('traffic review aggregates signals without returning source addresses', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const previous = process.env.DATABASE_PROVIDER;
    process.env.DATABASE_PROVIDER = 'd1';
    try {
        sqlite.exec(`
            CREATE TABLE campaigns (id TEXT, title TEXT);
            CREATE TABLE clicks (campaign_id TEXT, ip TEXT, created_at);
            CREATE TABLE impressions (campaign_id TEXT, created_at);
            INSERT INTO campaigns VALUES ('repeat01', '=unsafe'), ('highctr1', 'High CTR'), ('normal01', 'Normal');
        `);
        const now = new Date('2026-12-29T12:00:00Z');
        const recent = '2026-12-29T11:00:00Z';
        const click = sqlite.prepare('INSERT INTO clicks VALUES (?, ?, ?)');
        for (let i = 0; i < 6; i++) click.run('repeat01', '192.0.2.1', recent);
        for (let i = 0; i < 20; i++) click.run('highctr1', 'source-' + i, Date.parse(recent));
        click.run('normal01', '192.0.2.2', recent);
        click.run('normal01', '192.0.2.2', '2026-12-01T00:00:00Z');
        const impression = sqlite.prepare('INSERT INTO impressions VALUES (?, ?)');
        for (let i = 0; i < 100; i++) impression.run('highctr1', recent);
        const db = { $queryRaw: async (sql: Prisma.Sql) =>
            sqlite.prepare(sql.sql).all(...sql.values as SQLInputValue[]) } as unknown as PrismaClient;
        const report = await getTrafficQualityReport(1, 50, undefined, now, db);
        assert.equal(report.totalFlagged, 2);
        assert.deepEqual(report.rows[0].signals, ['REPEATED_SOURCE']);
        assert.equal(report.rows[0].excessClicks, 2);
        assert.deepEqual(report.rows[1].signals, ['HIGH_CTR']);
        assert.equal(report.rows[1].ctrPercent, 20);
        assert.ok(!JSON.stringify(report).includes('192.0.2.1'));
        assert.match(trafficQualityCsv(report), /"'=unsafe"/);
        assert.equal((await getTrafficQualityReport(1, 1, 'normal01', now, db)).totalFlagged, 0);
        const limited = await getTrafficQualityReport(1, 1, undefined, now, db);
        assert.equal(limited.rows.length, 1);
        assert.equal(limited.totalFlagged, 2);
    } finally {
        sqlite.close();
        if (previous === undefined) delete process.env.DATABASE_PROVIDER;
        else process.env.DATABASE_PROVIDER = previous;
    }
});

test('traffic review validates windows', () => {
    for (const days of [0, 8, 1.5, NaN]) assert.throws(() => trafficQualityWindow(days, new Date()), RangeError);
});
