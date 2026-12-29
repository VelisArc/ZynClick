import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Role } from '@prisma/client';
import { d1PortfolioTotalsQuery, getPortfolioReport, portfolioCsv, portfolioScope, portfolioWindow } from '../services/portfolio-report.service';

test('portfolio windows use UTC calendar days', () => {
    const window = portfolioWindow(3, new Date('2026-01-02T12:34:00Z'));
    assert.equal(window.start.toISOString(), '2025-12-31T00:00:00.000Z');
    assert.equal(window.end.toISOString(), '2026-01-02T12:34:00.000Z');
});

test('portfolio access is restricted to administrators and campaign owners', () => {
    assert.deepEqual(portfolioScope({ id: 'a', role: Role.ADMIN }), {});
    assert.deepEqual(portfolioScope({ id: 'a', role: Role.ADVERTISER }), { advertiser_id: 'a' });
    assert.throws(() => portfolioScope({ id: 'p', role: Role.PUBLISHER }));
});

test('portfolio CSV escapes spreadsheet formulas and quotes', () => {
    const csv = portfolioCsv([{
        id: 'c1', title: '=SUM("x")', status: 'ACTIVE', billing_model: 'CPM',
        budget: 100, spent: 10, impressions: 100, clicks: 1, billed: 2,
        ctr_percent: 1, ecpm: 20,
    }]);
    assert.ok(csv.includes('"\'=SUM(""x"")"'));
    assert.ok(csv.endsWith('\r\n'));
});

test('portfolio rejects invalid limits and future cutoffs before querying', async () => {
    const viewer = { id: 'a', role: Role.ADVERTISER };
    const now = new Date('2026-01-02T12:34:00Z');
    await assert.rejects(getPortfolioReport(viewer, { days: 0, limit: 10 }, now), RangeError);
    await assert.rejects(getPortfolioReport(viewer, { days: 1, limit: 101 }, now), RangeError);
    await assert.rejects(getPortfolioReport(viewer, {
        days: 1, limit: 10, asOf: '2026-01-03T00:00:00Z',
    }, now), RangeError);
});

test('D1 totals include mixed timestamp formats within the owned campaign window', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('CREATE TABLE impressions (campaign_id TEXT, created_at, billed_amount REAL)');
        const insert = db.prepare('INSERT INTO impressions VALUES (?, ?, ?)');
        const start = new Date('2026-01-01T00:00:00Z');
        const end = new Date('2026-01-02T00:00:00Z');
        insert.run('a', start.getTime(), 2);
        insert.run('a', '2026-01-01T12:00:00.000Z', 3);
        insert.run('a', end.getTime(), 10);
        insert.run('b', '2026-01-01T12:00:00.000Z', 100);
        const query = d1PortfolioTotalsQuery('impressions', ['a'], start, end);
        const rows = db.prepare(query.sql).all(...query.values as Array<string | number>);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].campaign_id, 'a');
        assert.equal(rows[0].total, 2);
        assert.equal(rows[0].billed, 5);
    } finally {
        db.close();
    }
});
