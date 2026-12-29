import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('delivery schedule migration preserves existing campaigns and revision tracking', () => {
  const db = new DatabaseSync(':memory:');
  const migration = name => readFileSync(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
  try {
    db.exec(migration('0001_initial.sql'));
    db.exec(migration('0002_revision.sql'));
    db.exec("INSERT INTO users(id,email,password_hash,updated_at) VALUES ('u1','a@example.com','hash','2026-01-01T00:00:00Z')");
    db.exec("INSERT INTO campaigns(id,advertiser_id,title,target_url,geo_target,updated_at) VALUES ('c1','u1','test','https://example.com','[]','2026-01-01T00:00:00Z')");
    db.exec(migration('0003_campaign_delivery_schedule.sql'));
    assert.equal(db.prepare('SELECT delivery_schedule FROM campaigns WHERE id = ?').get('c1').delivery_schedule, null);
    const before = db.prepare("SELECT revision FROM _zynclick_revision WHERE table_name = 'campaigns'").get().revision;
    db.prepare('UPDATE campaigns SET delivery_schedule = ? WHERE id = ?').run('{"timezone":"UTC"}', 'c1');
    const after = db.prepare("SELECT revision FROM _zynclick_revision WHERE table_name = 'campaigns'").get().revision;
    assert.equal(after, before + 1);
  } finally { db.close(); }
});
