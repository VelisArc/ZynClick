import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { readdir } from 'node:fs/promises';
import runtime from './runtime.cjs';
import assert from 'node:assert/strict';
import test from 'node:test';

test('migrations adopt an existing schema and run only once', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(await readFile(new URL('./migrations/0001_initial.sql', import.meta.url), 'utf8'));
  // An existing compatible column can be adopted after a prior schema push.
  db.exec('ALTER TABLE campaigns ADD COLUMN inventory_domain_policy TEXT');
  db.exec('ALTER TABLE campaigns ADD COLUMN frequency_policy TEXT');
  db.exec('ALTER TABLE campaigns ADD COLUMN daily_spend_limit REAL');
  db.exec('ALTER TABLE campaigns ADD COLUMN daily_spend_day TEXT');
  db.exec('ALTER TABLE campaigns ADD COLUMN daily_spend_amount REAL NOT NULL DEFAULT 0');
  const originalFetch = globalThis.fetch;
  const env = { ...process.env };
  Object.assign(process.env, {
    DATABASE_PROVIDER: 'd1', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    CLOUDFLARE_DATABASE_ID: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5', CLOUDFLARE_D1_TOKEN: 'test',
  });
  globalThis.fetch = async (_url, init) => {
    const { batch } = JSON.parse(init.body);
    db.exec('BEGIN');
    try {
      const result = batch.map(({ sql, params = [] }) => {
        const stmt = db.prepare(sql);
        const rows = stmt.columns().length ? stmt.all(...params) : (stmt.run(...params), []);
        return { success: true, results: rows };
      });
      db.exec('COMMIT');
      return Response.json({ success: true, result });
    } catch (error) {
      db.exec('ROLLBACK');
      return Response.json({ success: false, errors: [{ message: error.message }] }, { status: 400 });
    }
  };
  try {
    await import('./migrate.mjs?first');
    const migrationCount = (await readdir(new URL('./migrations/', import.meta.url))).filter(name => /^\d+_.*\.sql$/.test(name)).length;
    assert.equal(db.prepare('SELECT count(*) n FROM _zynclick_migrations').get().n, migrationCount);
    const pause = db.prepare('PRAGMA table_info(ad_units)').all().find(column => column.name === 'publisher_paused');
    assert.equal(pause.notnull, 1);
    assert.equal(String(pause.dflt_value), '0');
    const domainPolicy = db.prepare('PRAGMA table_info(campaigns)').all().find(column => column.name === 'inventory_domain_policy');
    assert.equal(domainPolicy.type, 'TEXT');
    assert.equal(domainPolicy.notnull, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM _zynclick_revision').get().n, runtime.tables.length);
    await import('./migrate.mjs?second');
    assert.equal(db.prepare('SELECT count(*) n FROM _zynclick_migrations').get().n, migrationCount);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    db.close();
  }
});
