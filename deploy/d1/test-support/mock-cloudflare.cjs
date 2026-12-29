// Test-only D1 HTTP emulator. Never load this in a deployed process.
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.env.ZYNCLICK_TEST_D1_FILE);
db.exec('PRAGMA foreign_keys = ON');
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname !== 'api.cloudflare.com') {
    if (['localhost', '127.0.0.1'].includes(url.hostname)) return originalFetch(request);
    throw new Error('External network disabled in D1 smoke test');
  }
  const body = await request.json();
  const raw = url.pathname.endsWith('/raw');
  db.exec('BEGIN');
  try {
    const result = (body.batch || [body]).map(({ sql, params = [] }) => {
      let stmt;
      try { stmt = db.prepare(sql); } catch (error) {
        console.error('D1 test SQL preparation failed:', error.message, sql);
        throw error;
      }
      const columns = stmt.columns().map(c => c.name);
      let rows = [], changes = 0;
      if (columns.length) {
        if (raw) stmt.setReturnArrays(true);
        rows = stmt.all(...params);
      } else {
        changes = Number(stmt.run(...params).changes);
      }
      return { success: true, meta: { changes }, results: raw ? { columns, rows } : rows };
    });
    db.exec('COMMIT');
    return Response.json({ success: true, errors: [], result });
  } catch (error) {
    db.exec('ROLLBACK');
    return Response.json({ success: false, errors: [{ message: error.message }] }, { status: 400 });
  }
};
