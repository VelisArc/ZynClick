const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const test = require('node:test');
const { recordD1Conversion, recordD1ConversionBatch } = require('./conversion-attribution.cjs');
const applyTestMigrations = require('./test-support/apply-migrations.cjs');

test('conversion attribution enforces ownership, opt-in, time window and idempotency', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    applyTestMigrations(db);
    db.exec(`INSERT INTO users(id,email,password_hash,updated_at) VALUES
      ('owner','a@example.com','hash','2026-01-01'),('other','b@example.com','hash','2026-01-01');
      INSERT INTO campaigns(id,advertiser_id,title,target_url,geo_target,updated_at,conversion_tracking_since)
      VALUES ('campaign','owner','Test','https://example.com','[]','2026-01-01','2026-01-02T00:00:00.000Z');
      INSERT INTO clicks(id,campaign_id,ip,created_at) VALUES
      ('valid','campaign','127.0.0.1','2026-01-03T00:00:00.000Z'),
      ('old','campaign','127.0.0.1','2025-12-01T00:00:00.000Z'),
      ('future','campaign','127.0.0.1','2026-02-01T00:00:00.000Z'),
      ('epoch','campaign','127.0.0.1','1767398400000');
      INSERT INTO webhook_endpoints(id,user_id,url,secret_ciphertext,enabled,updated_at) VALUES
      ('hook','owner','https://example.com/hook','encrypted',1,'2026-01-01'),
      ('other-hook','other','https://example.com/other','encrypted',1,'2026-01-01');`);
    const batch = async statements => {
      db.exec('BEGIN');
      try {
        const results = statements.map(({ sql, params }) => {
          const stmt = db.prepare(sql);
          if (stmt.columns().length) return stmt.all(...params);
          stmt.run(...params); return [];
        });
        db.exec('COMMIT'); return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    };
    const input = { campaignId: 'campaign', clickId: 'valid', externalId: 'order-1', valueMinor: 12500 };
    const record = (owner, changes = {}) => recordD1Conversion(batch, owner, { ...input, ...changes },
      '2026-01-10T00:00:00.000Z', '2025-12-11T00:00:00.000Z');
    assert.equal((await record('other')).owned, false);
    assert.equal((await record('owner', { clickId: 'old' })).conversion, null);
    assert.equal((await record('owner', { clickId: 'future' })).conversion, null);
    const first = await record('owner');
    assert.equal(first.created, true);
    const retry = await record('owner');
    assert.equal(retry.created, false);
    assert.equal(retry.conversion.id, first.conversion.id);
    assert.equal((await record('owner', { clickId: 'epoch', externalId: 'order-2' })).created, true);
    const bulk = await recordD1ConversionBatch(batch, 'owner', [
      { ...input, id: 'bulk-id', externalId: 'order-3' }, { ...input, id: 'retry-id', externalId: 'order-3' },
    ], '2026-01-10T00:00:00.000Z', '2025-12-11T00:00:00.000Z');
    assert.equal(bulk.conversions.length, 1);
    assert.equal(bulk.conversions[0].id, 'bulk-id');
    assert.equal(db.prepare('SELECT count(*) n FROM webhook_deliveries WHERE endpoint_id = ?').get('hook').n, 3);
    assert.equal(db.prepare('SELECT count(*) n FROM webhook_deliveries WHERE endpoint_id = ?').get('other-hook').n, 0);
    db.exec('UPDATE campaigns SET conversion_tracking_since = NULL');
    assert.equal((await record('owner', { externalId: 'order-4' })).conversion, null);
    assert.equal(db.prepare('SELECT count(*) n FROM conversions').get().n, 3);
  } finally { db.close(); }
});
