// D1 has atomic batches but no interactive transactions. Run a callback against
// an isolated SQLite snapshot, then replay its writes in one revision-guarded
// D1 batch. Changes to tables read by the callback abort the batch.
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { PrismaD1 } = require('@prisma/adapter-d1');
const { PrismaClient, Prisma: D1Prisma } = require('../../apps/api/generated/d1');
const { Prisma: PgPrisma } = require('@prisma/client');

const initial = readFileSync(path.join(__dirname, 'migrations/0001_initial.sql'), 'utf8');
// Apply additive schema DDL to the local snapshot. Remote data migrations and
// revision triggers must never be replayed while hydrating a snapshot.
const migrationDir = path.join(__dirname, 'migrations');
const extraSchema = readdirSync(migrationDir).filter(name => /^\d+_.*\.sql$/.test(name) && !/^000[12]_/.test(name))
  .sort().flatMap(name => readFileSync(path.join(migrationDir, name), 'utf8')
    .replace(/^--[^\n]*\n/gm, '').split(/\n\s*\n/).map(s => s.trim())
    .filter(s => /^(?:ALTER TABLE|CREATE (?:TABLE|(?:UNIQUE )?INDEX))\b/i.test(s))).join('\n');
const initialTables = [...initial.matchAll(/CREATE TABLE "(\w+)"/g)].map(m => m[1]);
const tables = [...new Set([...initialTables, ...[...extraSchema.matchAll(/CREATE TABLE "(\w+)"/gi)].map(m => m[1])])];
const MAX_ROWS = 5000;
const MAX_WRITES = 90;
const quote = s => '"' + s.replaceAll('"', '""') + '"';

function normalize(value) {
  if (value === PgPrisma.JsonNull) return D1Prisma.JsonNull;
  if (value === PgPrisma.DbNull) return D1Prisma.DbNull;
  if (value === PgPrisma.AnyNull) return D1Prisma.AnyNull;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

function normalizeClient(client) {
  return new Proxy(client, {
    get(target, key) {
      const value = target[key];
      if (typeof key === 'string' && !key.startsWith('$') && value && typeof value === 'object') {
        return new Proxy(value, {
          get(delegate, method) {
            const fn = delegate[method];
            return typeof fn === 'function' ? (...args) => fn.apply(delegate, args.map(normalize)) : fn;
          },
        });
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function createTransport({ accountId, databaseId, token }) {
  if (!/^[a-f0-9]{32}$/i.test(accountId || '') ||
      !/^[a-f0-9-]{36}$/i.test(databaseId || '') || !token) {
    throw new Error('Cloudflare D1 account, database and token are required');
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  return async batch => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch }),
      signal: AbortSignal.timeout(60000),
    });
    const body = await response.json();
    if (!response.ok || !body.success || !Array.isArray(body.result) ||
        body.result.some(r => !r.success)) {
      // Do not log credentials, SQL parameters or provider payloads.
      const conflict = JSON.stringify(body.errors || []).includes('ZYNCLICK_CONCURRENT_UPDATE');
      throw new Error(conflict ? 'D1 concurrent update; retry the request' : 'D1 batch failed');
    }
    return body.result.map(r => r.results || []);
  };
}

function localBinding(db, writes, ensureTables) {
  function prepare(sql, args = []) {
    return {
      bind(...values) { return prepare(sql, values); },
      async raw() {
        await ensureTables(sql);
        const stmt = db.prepare(sql);
        const names = stmt.columns().map(c => c.name);
        stmt.setReturnArrays(true);
        const rows = stmt.all(...args);
        record(sql, args);
        return [names, ...rows];
      },
      async run() {
        await ensureTables(sql);
        const result = db.prepare(sql).run(...args);
        record(sql, args);
        return { meta: { changes: Number(result.changes) } };
      },
    };
  }
  function record(sql, args) {
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      writes.push({ sql, params: args });
      if (writes.length > MAX_WRITES) throw new Error('D1 transaction write limit exceeded');
    } else if (!/^\s*SELECT\b/i.test(sql)) {
      throw new Error('Unsupported statement in D1 transaction');
    }
  }
  return { prepare };
}

async function snapshot(batch) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(initial);
    db.exec(extraSchema);
    db.exec('PRAGMA foreign_keys = OFF');
    const loaded = new Set();
    const versions = new Map();
    let hydration = Promise.resolve();
    function ensureTables(sql) {
      const task = hydration.then(() => hydrate(sql));
      hydration = task.catch(() => {});
      return task;
    }
    async function hydrate(sql) {
      // Inserts can be checked against remote constraints at commit. Deletes
      // need the full relation graph so SQLite can apply cascades locally.
      const deleting = /^\s*DELETE\b/i.test(sql);
      const insertTarget = /^\s*INSERT\s+INTO\s+(?:"\w+"\.)?"(\w+)"/i.exec(sql)?.[1];
      const needed = tables.filter(t => !loaded.has(t) &&
        (deleting || (t !== insertTarget && new RegExp(`\\b${t}\\b`, 'i').test(sql))));
      if (needed.length) {
        const result = await batch([
          { sql: `SELECT table_name, revision FROM _zynclick_revision WHERE table_name IN (${needed.map(() => '?').join(',')})`, params: needed },
          ...needed.map(t => ({ sql: `SELECT * FROM ${quote(t)} LIMIT ${MAX_ROWS + 1}`, params: [] })),
        ]);
        if (result.length !== needed.length + 1 || result[0].length !== needed.length ||
            result.slice(1).some(r => r.length > MAX_ROWS)) {
          throw new Error('D1 snapshot capacity exceeded; migrate to targeted atomic operations');
        }
        for (const row of result[0]) versions.set(row.table_name, row.revision);
        for (let i = 0; i < needed.length; i++) {
          const data = result[i + 1];
          if (data.length) {
            const keys = Object.keys(data[0]);
            const stmt = db.prepare(`INSERT INTO ${quote(needed[i])} (${keys.map(quote).join(',')}) VALUES (${keys.map(() => '?').join(',')})`);
            for (const row of data) stmt.run(...keys.map(k => row[k]));
          }
          loaded.add(needed[i]);
        }
      }
      if (deleting) {
        if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Invalid D1 snapshot relations');
        db.exec('PRAGMA foreign_keys = ON');
      }
    }
    return { db, versions, ensureTables };
  } catch (error) {
    db.close();
    throw error;
  }
}

function createD1Client(config, overrides = {}) {
  const batch = overrides.batch || createTransport(config);
  const adapter = new PrismaD1({
    CLOUDFLARE_ACCOUNT_ID: config.accountId,
    CLOUDFLARE_DATABASE_ID: config.databaseId,
    CLOUDFLARE_D1_TOKEN: config.token,
  });
  // Reject any unexpected implicit transaction on the remote adapter.
  const guarded = {
    provider: adapter.provider, adapterName: adapter.adapterName,
    async connect() {
      const connection = await adapter.connect();
      connection.startTransaction = async () => { throw new Error('Remote D1 transaction must use the guarded batch'); };
      return connection;
    },
  };
  const remote = overrides.remote || new PrismaClient({ adapter: guarded });
  async function transaction(callback) {
    if (typeof callback !== 'function') throw new Error('D1 requires a transaction callback');
    const { db, versions, ensureTables } = await snapshot(batch);
    const writes = [];
    const local = new PrismaClient({ adapter: new PrismaD1(localBinding(db, writes, ensureTables)) });
    try {
      const result = await callback(normalizeClient(local));
      if (writes.length) {
        const entries = [...versions];
        const guard = entries.length ? [{
          sql: `INSERT INTO _zynclick_commit_guard (table_name, expected) VALUES ${entries.map(() => '(?, ?)').join(',')}`,
          params: entries.flat(),
        }] : [];
        await batch([
          ...guard,
          ...writes,
          ...(guard.length ? [{ sql: 'DELETE FROM _zynclick_commit_guard', params: [] }] : []),
        ]);
      } else if (versions.size) {
        const names = [...versions.keys()];
        const [check] = await batch([{
          sql: `SELECT table_name, revision FROM _zynclick_revision WHERE table_name IN (${names.map(() => '?').join(',')})`,
          params: names,
        }]);
        if (check.length !== versions.size || check.some(r => versions.get(r.table_name) !== r.revision)) {
          throw new Error('D1 concurrent update; retry the request');
        }
      }
      return result;
    } finally {
      await local.$disconnect();
      db.close();
    }
  }
  const readMethods = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
  const writeMethods = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany']);
  return new Proxy(remote, {
    get(target, key) {
      if (key === '$transaction') return transaction;
      const value = target[key];
      if (typeof key === 'string' && !key.startsWith('$') && value && typeof value === 'object') {
        return new Proxy(value, {
          get(delegate, method) {
            if (writeMethods.has(method)) return (...args) => transaction(tx => tx[key][method](...args));
            if (readMethods.has(method)) return (...args) => delegate[method](...args.map(normalize));
            return delegate[method];
          },
        });
      }
      if (key === '$executeRaw' || key === '$executeRawUnsafe' || key === '$queryRawUnsafe') {
        return () => { throw new Error('Unsafe raw D1 operations are disabled'); };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

module.exports = { createD1Client, createTransport, tables, initialTables };
