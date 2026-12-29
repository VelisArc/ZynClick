const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { postD1SupportMessage } = require('./support-conversation.cjs');
const applyTestMigrations = require('./test-support/apply-migrations.cjs');

test('support replies enforce ownership, idempotency and ticket lifecycle in an atomic D1 batch', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    applyTestMigrations(db);
    db.exec("INSERT INTO users(id,email,password_hash,updated_at) VALUES ('owner','a@example.com','hash','2026-01-01'),('other','b@example.com','hash','2026-01-01'),('admin','c@example.com','hash','2026-01-01')");
    db.exec("INSERT INTO support_tickets(id,user_id,subject,message,status,updated_at) VALUES ('ticket','owner','Help','Details','RESOLVED','2026-01-01')");
    const batch = async statements => {
      db.exec('BEGIN');
      try {
        const result = statements.map(({ sql, params }) => {
          const stmt = db.prepare(sql);
          if (stmt.columns().length) return stmt.all(...params);
          stmt.run(...params); return [];
        });
        db.exec('COMMIT'); return result;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    };
    const owner = { id: 'owner', role: 'ADVERTISER' };
    const key = '00000000-0000-4000-8000-000000000001';
    assert.equal((await postD1SupportMessage(batch, 'ticket', { id: 'other', role: 'ADVERTISER' }, 'No', key)).error, 'not_found');
    const first = await postD1SupportMessage(batch, 'ticket', owner, 'Reply', key);
    assert.equal(db.prepare('SELECT status FROM support_tickets').get().status, 'OPEN');
    assert.equal((await postD1SupportMessage(batch, 'ticket', owner, 'Reply', key)).message.id, first.message.id);
    assert.equal((await postD1SupportMessage(batch, 'ticket', owner, 'Different', key)).error, 'key_conflict');
    assert.equal(db.prepare('SELECT count(*) n FROM support_messages').get().n, 1);
    const admin = await postD1SupportMessage(batch, 'ticket', { id: 'admin', role: 'ADMIN' }, 'Response', '00000000-0000-4000-8000-000000000002');
    assert.equal(admin.message.sender_role, 'ADMIN');
    assert.equal(db.prepare('SELECT status FROM support_tickets').get().status, 'IN_REVIEW');
    db.exec("UPDATE support_tickets SET status = 'CLOSED'");
    assert.equal((await postD1SupportMessage(batch, 'ticket', owner, 'Late', '00000000-0000-4000-8000-000000000003')).error, 'closed');
  } finally { db.close(); }
});
