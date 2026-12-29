// Exercise the reporting queries through the D1 HTTP adapter using local SQLite.
require('tsx/cjs');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createD1Client } = require('./runtime.cjs');
const { getPublisherInventoryReport, getPublisherUnitTrend } = require('../../apps/api/src/services/publisher-inventory-report.service.ts');

test('D1 inventory reports isolate owners and reconcile daily delivery', async () => {
  const db = new DatabaseSync(':memory:');
  applyTestMigrations(db);
  db.exec(`
    INSERT INTO users (id, email, password_hash, role, updated_at) VALUES
      ('owner', 'owner@example.com', 'hash', 'PUBLISHER', '2026-01-01'),
      ('other', 'other@example.com', 'hash', 'PUBLISHER', '2026-01-01');
    INSERT INTO publishers (id, user_id, website_url, domain, status, updated_at) VALUES
      ('site', 'owner', 'https://example.com', 'example.com', 'APPROVED', '2026-01-01'),
      ('other-site', 'other', 'https://other.example', 'other.example', 'APPROVED', '2026-01-01');
    INSERT INTO ad_units (id, publisher_id, name, size, code_snippet) VALUES
      ('unit', 'site', 'Main', '300x250', ''), ('unit-z', 'site', 'Secondary', '300x250', ''),
      ('other-unit', 'other-site', 'Other', '300x250', '');
    INSERT INTO campaigns (id, advertiser_id, title, target_url, geo_target, updated_at)
      VALUES ('campaign', 'owner', 'Campaign', 'https://example.com', '[]', '2026-01-01');
    INSERT INTO impressions (id, campaign_id, ad_unit_id, ip, billed_amount, publisher_earnings, created_at) VALUES
      ('i1', 'campaign', 'unit', '127.0.0.1', 2, 1.4, '2026-12-28T12:00:00.000Z'),
      ('i2', 'campaign', 'other-unit', '127.0.0.1', 8, 5.6, '2026-12-28T12:00:00.000Z'),
      ('i3', 'campaign', 'unit', '127.0.0.1', 2, 1.4, '2026-12-18T12:00:00.000Z');
    INSERT INTO clicks (id, campaign_id, ad_unit_id, ip, billed_amount, publisher_earnings, created_at) VALUES
      ('c1', 'campaign', 'unit', '127.0.0.1', 1, 0.7, '2026-12-28T13:00:00.000Z');
  `);
  const insertImpression = db.prepare('INSERT INTO impressions (id, campaign_id, ad_unit_id, ip, billed_amount, publisher_earnings, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insertImpression.run('numeric-time', 'campaign', 'unit', '127.0.0.1', 2, 1.4, Date.parse('2026-12-27T12:00:00Z'));
  insertImpression.run('at-cutoff', 'campaign', 'unit', '127.0.0.1', 9, 6.3, '2026-12-29T12:00:00.000Z');
  const originalFetch = globalThis.fetch;
  const originalProvider = process.env.DATABASE_PROVIDER;
  process.env.DATABASE_PROVIDER = 'd1';
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    assert.equal(url.hostname, 'api.cloudflare.com');
    const payload = await req.json();
    const results = (payload.batch || [payload]).map(({ sql, params = [] }) => {
      const stmt = db.prepare(sql);
      const columns = stmt.columns().map(c => c.name);
      if (url.pathname.endsWith('/raw')) {
        stmt.setReturnArrays(true);
        return { success: true, results: { columns, rows: stmt.all(...params) }, meta: { changes: 0 } };
      }
      return { success: true, results: stmt.all(...params), meta: { changes: 0 } };
    });
    return Response.json({ success: true, errors: [], result: results });
  };
  const client = createD1Client({ accountId: 'a'.repeat(32), databaseId: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5', token: 'test' });
  const now = new Date('2026-12-29T12:00:00Z');
  try {
    const report = await getPublisherInventoryReport('owner', { days: 7, limit: 10 }, now, client);
    assert.deepEqual(report.rows.map(row => row.id), ['unit', 'unit-z']);
    assert.equal(report.rows[0].current.impressions, 2);
    assert.equal(report.rows[0].current.clicks, 1);
    assert.equal(report.rows[0].current.earnings, 3.5);
    assert.equal(report.rows[0].previous.impressions, 1);
    const first = await getPublisherInventoryReport('owner', { days: 7, limit: 1 }, now, client);
    assert.equal(first.nextCursor, 'unit');
    const second = await getPublisherInventoryReport('owner', {
      days: 7, limit: 1, after: first.nextCursor, asOf: first.period.end
    }, now, client);
    assert.deepEqual(second.rows.map(row => row.id), ['unit-z']);
    assert.equal(second.nextCursor, null);
    const foreign = await getPublisherInventoryReport('owner', { days: 7, limit: 10, websiteId: 'other-site' }, now, client);
    assert.deepEqual(foreign.rows, []);
    assert.equal(await getPublisherUnitTrend('owner', 'other-unit', 7, undefined, now, client), null);
    const trend = await getPublisherUnitTrend('owner', 'unit', 7, undefined, now, client);
    assert.equal(trend.daily.reduce((n, row) => n + row.impressions, 0), 2);
    assert.equal(trend.daily.reduce((n, row) => n + row.clicks, 0), 1);
    assert.equal(Math.round(trend.daily.reduce((n, row) => n + row.earnings, 0) * 100) / 100, 3.5);
  } finally {
    await client.$disconnect();
    globalThis.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = originalProvider;
    db.close();
  }
});
const applyTestMigrations = require('./test-support/apply-migrations.cjs');
