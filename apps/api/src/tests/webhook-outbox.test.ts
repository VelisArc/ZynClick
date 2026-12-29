import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('D1 outbox queues conversions atomically for enabled owners only', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec(`PRAGMA foreign_keys = ON;
            CREATE TABLE users (id TEXT PRIMARY KEY);
            CREATE TABLE campaigns (id TEXT PRIMARY KEY, advertiser_id TEXT);
            CREATE TABLE conversions (id TEXT PRIMARY KEY, campaign_id TEXT);
            CREATE TABLE _zynclick_revision (table_name TEXT PRIMARY KEY, revision INTEGER);
            INSERT INTO users VALUES ('owner'), ('other');
            INSERT INTO campaigns VALUES ('campaign', 'owner');`);
        db.exec(readFileSync(resolve(__dirname, '../../../../deploy/d1/migrations/0008_conversion_webhooks.sql'), 'utf8'));
        const endpoint = db.prepare('INSERT INTO webhook_endpoints (id, user_id, url, secret_ciphertext, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        endpoint.run('e1', 'owner', 'https://example.com', 'cipher', 1, '2026-01-01');
        endpoint.run('e2', 'other', 'https://example.com', 'cipher', 1, '2026-01-01');
        db.exec("INSERT INTO conversions VALUES ('c1', 'campaign')");
        assert.deepEqual(db.prepare('SELECT endpoint_id, conversion_id FROM webhook_deliveries').all()
            .map(row => [row.endpoint_id, row.conversion_id]), [['e1', 'c1']]);
        db.exec("UPDATE webhook_endpoints SET enabled = 0 WHERE id = 'e1'; INSERT INTO conversions VALUES ('c2', 'campaign')");
        assert.equal(db.prepare('SELECT count(*) AS n FROM webhook_deliveries').get()?.n, 1);
        assert.ok(Number(db.prepare("SELECT revision FROM _zynclick_revision WHERE table_name = 'webhook_deliveries'").get()?.revision) > 0);
    } finally { db.close(); }
});
