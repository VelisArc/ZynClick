const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createD1Client } = require('./runtime.cjs');
const applyTestMigrations = require('./test-support/apply-migrations.cjs');

function fixture() {
  const db = new DatabaseSync(':memory:');
  applyTestMigrations(db);
  let beforeCommit;
  const batch = async statements => {
    if (statements[0].sql.startsWith('INSERT INTO _zynclick_commit_guard') && beforeCommit) {
      const hook = beforeCommit;
      beforeCommit = undefined;
      hook();
    }
    db.exec('BEGIN');
    try {
      const result = statements.map(({ sql, params = [] }) => {
        const stmt = db.prepare(sql);
        if (stmt.columns().length) return stmt.all(...params);
        stmt.run(...params);
        return [];
      });
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const client = createD1Client({}, { batch, remote: { user: {}, campaign: {} } });
  return { db, client, onCommit: hook => { beforeCommit = hook; } };
}

test('guarded D1 transactions commit, roll back and reject concurrent changes', async () => {
  const { db, client, onCommit } = fixture();
  try {
    const user = await client.$transaction(tx => tx.user.create({
      data: { email: 'test@example.com', password_hash: 'test', wallet_balance: 100 },
    }));
    assert.equal(user.email, 'test@example.com');
    assert.ok(user.created_at instanceof Date);
    assert.equal(new Date(db.prepare('SELECT created_at FROM users WHERE id = ?').get(user.id).created_at).getTime(), user.created_at.getTime());
    const campaign = await client.$transaction(tx => tx.campaign.create({
      data: { advertiser_id: user.id, title: 'Test', target_url: 'https://example.com', geo_target: ['IN'], budget: 10,
        delivery_schedule: '{"timezone":"UTC","windows":[{"day":1,"start":0,"end":60}]}' },
    }));
    assert.deepEqual(campaign.geo_target, ['IN']);
    assert.equal(db.prepare('SELECT delivery_schedule FROM campaigns WHERE id = ?').get(campaign.id).delivery_schedule,
      '{"timezone":"UTC","windows":[{"day":1,"start":0,"end":60}]}');
    const { Prisma } = require('@prisma/client');
    await client.campaign.update({ where: { id: campaign.id }, data: { creative_payload: Prisma.JsonNull } });
    assert.equal(db.prepare('SELECT count(*) n FROM campaigns').get().n, 1);
    await assert.rejects(client.$transaction(async tx => {
      await tx.user.update({ where: { id: user.id }, data: { wallet_balance: { decrement: 20 } } });
      throw new Error('cancel');
    }), /cancel/);
    assert.equal(db.prepare('SELECT wallet_balance FROM users').get().wallet_balance, 100);
    onCommit(() => db.exec('UPDATE users SET wallet_balance = 90'));
    await assert.rejects(client.$transaction(tx => tx.user.update({
      where: { id: user.id }, data: { wallet_balance: { decrement: 20 } },
    })), /CONCURRENT_UPDATE/);
    assert.equal(db.prepare('SELECT wallet_balance FROM users').get().wallet_balance, 90);
    await client.user.delete({ where: { id: user.id } });
    assert.equal(db.prepare('SELECT count(*) n FROM campaigns').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM _zynclick_commit_guard').get().n, 0);
  } finally {
    db.close();
  }
});

test('HTTP adapter reads and guarded writes use the D1 API shapes', async () => {
  const db = new DatabaseSync(':memory:');
  applyTestMigrations(db);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.hostname, 'api.cloudflare.com');
    const body = await request.json();
    const raw = url.pathname.endsWith('/raw');
    const queries = body.batch || [body];
    db.exec('BEGIN');
    try {
      const result = queries.map(({ sql, params = [] }) => {
        const stmt = db.prepare(sql);
        const columns = stmt.columns().map(c => c.name);
        let rows = [];
        let changes = 0;
        if (columns.length) {
          if (raw) stmt.setReturnArrays(true);
          rows = stmt.all(...params);
        } else {
          changes = Number(stmt.run(...params).changes);
        }
        return { success: true, meta: { changes }, results: raw ? { columns, rows } : rows };
      });
      db.exec('COMMIT');
      return Response.json({ success: true, errors: [], messages: [], result });
    } catch (error) {
      db.exec('ROLLBACK');
      return Response.json({ success: false, errors: [{ message: error.message }], result: [] }, { status: 400 });
    }
  };
  const client = createD1Client({
    accountId: 'a'.repeat(32), databaseId: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5', token: 'test',
  });
  try {
    const user = await client.user.create({ data: { email: 'http@example.com', password_hash: 'test' } });
    const found = await client.user.findUnique({ where: { id: user.id } });
    assert.equal(found.email, 'http@example.com');
    assert.ok(found.created_at instanceof Date);
    await client.$transaction(async tx => {
      await tx.user.update({ where: { id: user.id }, data: { wallet_balance: { increment: 15 } } });
      await tx.paymentTransaction.create({ data: {
        user_id: user.id, type: 'ADJUSTMENT', status: 'SUCCESS', amount: 15,
      } });
    });
    assert.equal((await client.user.findUnique({ where: { id: user.id } })).wallet_balance, 15);
    const totals = await client.$queryRaw`SELECT COUNT(*) AS n FROM payment_transactions`;
    assert.equal(Number(totals[0].n), 1);
  } finally {
    await client.$disconnect();
    globalThis.fetch = originalFetch;
    db.close();
  }
});
