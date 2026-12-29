const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

test('daily analytics aggregates UTC days through the D1 adapter', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE impressions (campaign_id TEXT, created_at INTEGER); CREATE TABLE clicks (campaign_id TEXT, created_at INTEGER)');
  const insert = db.prepare('INSERT INTO impressions VALUES (?, ?)');
  insert.run('campaign', Date.parse('2026-01-01T00:00:00Z'));
  insert.run('campaign', Date.parse('2026-01-01T23:59:59Z'));
  insert.run('other', Date.parse('2026-01-01T12:00:00Z'));
  db.prepare('INSERT INTO clicks VALUES (?, ?)').run('campaign', Date.parse('2026-01-01T12:00:00Z'));
  const originalFetch = globalThis.fetch;
  Object.assign(process.env, {
    DATABASE_PROVIDER: 'd1', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    CLOUDFLARE_DATABASE_ID: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5', CLOUDFLARE_D1_TOKEN: 'test',
  });
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const body = await request.json();
    try {
      const result = (body.batch || [body]).map(({ sql, params = [] }) => {
        const statement = db.prepare(sql);
        const columns = statement.columns().map(column => column.name);
        if (new URL(request.url).pathname.endsWith('/raw')) statement.setReturnArrays(true);
        const rows = statement.all(...params);
        return { success: true, meta: {}, results: Array.isArray(rows[0]) || !rows.length ? { columns, rows } : rows };
      });
      return Response.json({ success: true, errors: [], result });
    } catch (error) {
      return Response.json({ success: false, errors: [{ message: error.message }], result: [] }, { status: 400 });
    }
  };
  let prisma;
  try {
    const analytics = require('../../apps/api/dist/services/daily-analytics.service.js');
    prisma = require('../../apps/api/dist/lib/prisma.js').default;
    const rows = await analytics.readDailyCampaignCounts('campaign', 2, new Date('2026-01-01T18:00:00Z'));
    assert.deepEqual(rows.map(({ date, impressions, clicks }) => ({ date, impressions, clicks })), [
      { date: '2025-12-31', impressions: 0, clicks: 0 },
      { date: '2026-01-01', impressions: 2, clicks: 1 },
    ]);
  } finally {
    if (prisma) await prisma.$disconnect();
    globalThis.fetch = originalFetch;
    db.close();
  }
});
