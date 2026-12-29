import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import schemaDrift from './check-schema-drift.cjs';

const sql = readFileSync(new URL('./migrations/0001_initial.sql', import.meta.url), 'utf8');

test('all migrated D1 columns cover the generated Prisma schema', () => {
  assert.deepEqual(schemaDrift.checkSchemaDrift(), []);
});

test('D1 initial schema enforces core constraints and cascades', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(sql);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get().n, 16);
    db.exec("INSERT INTO users(id,email,password_hash,updated_at) VALUES ('u1','a@example.com','hash','2026-01-01T00:00:00Z')");
    assert.throws(() => db.exec("INSERT INTO users(id,email,password_hash,role,updated_at) VALUES ('u2','b@example.com','hash','INVALID','2026-01-01T00:00:00Z')"));
    assert.throws(() => db.exec("INSERT INTO users(id,email,password_hash,updated_at) VALUES ('u2','a@example.com','hash','2026-01-01T00:00:00Z')"));
    db.exec("INSERT INTO campaigns(id,advertiser_id,title,target_url,geo_target,updated_at) VALUES ('c1','u1','test','https://example.com','[\"IN\"]','2026-01-01T00:00:00Z')");
    assert.throws(() => db.exec("UPDATE campaigns SET geo_target = 'invalid' WHERE id = 'c1'"));
    db.exec("DELETE FROM users WHERE id = 'u1'");
    assert.equal(db.prepare('SELECT count(*) AS n FROM campaigns').get().n, 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});
