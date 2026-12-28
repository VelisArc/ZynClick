import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import runtime from './runtime.cjs';

if (process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1') {
  const batch = runtime.createTransport({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    databaseId: process.env.CLOUDFLARE_DATABASE_ID,
    token: process.env.CLOUDFLARE_D1_TOKEN,
  });
  const run = sql => ({ sql, params: [] });
  await batch([run('CREATE TABLE IF NOT EXISTS _zynclick_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL)')]);
  const [appliedRows] = await batch([run('SELECT name, checksum FROM _zynclick_migrations')]);
  const applied = new Map(appliedRows.map(r => [r.name, r.checksum]));
  const dir = new URL('./migrations/', import.meta.url);
  const files = (await readdir(dir)).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
  for (const name of files) {
    const sql = await readFile(new URL(name, dir), 'utf8');
    const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
    if (applied.has(name)) {
      if (applied.get(name) !== checksum) throw new Error('Applied D1 migration changed: ' + name);
      continue;
    }
    const [objects] = await batch([run("SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger')")]);
    const names = new Set(objects.map(o => o.name));
    const initialAlreadyApplied = name === '0001_initial.sql' && runtime.tables.every(t => names.has(t));
    const revisionAlreadyApplied = name === '0002_revision.sql' && names.has('_zynclick_revision') &&
      names.has('zynclick_guard') && runtime.tables.every(t =>
        ['insert', 'update', 'delete'].every(op => names.has(`zynclick_${t}_${op}`)));
    if (name === '0001_initial.sql' && !initialAlreadyApplied && runtime.tables.some(t => names.has(t))) {
      throw new Error('Partial D1 schema found; review before migration');
    }
    if (name === '0002_revision.sql' && names.has('_zynclick_revision') && !revisionAlreadyApplied) {
      throw new Error('Partial D1 revision migration found');
    }
    // Each statement is separated by a blank line. Keep trigger bodies intact.
    const statements = initialAlreadyApplied || revisionAlreadyApplied ? [] :
      sql.replace(/^--[^\n]*\n/gm, '').trim().split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
    if (statements.length > 99) throw new Error('D1 migration exceeds batch limit: ' + name);
    await batch([
      ...statements.map(run),
      { sql: 'INSERT INTO _zynclick_migrations (name, checksum) VALUES (?, ?)', params: [name, checksum] },
    ]);
  }
  const [triggers] = await batch([run("SELECT name FROM sqlite_master WHERE type = 'trigger'")]);
  const present = new Set(triggers.map(t => t.name));
  const expected = ['zynclick_guard', ...runtime.tables.flatMap(t =>
    ['insert', 'update', 'delete'].map(op => `zynclick_${t}_${op}`))];
  if (!expected.every(t => present.has(t))) throw new Error('D1 revision triggers are incomplete');
  console.log('D1 migrations and transaction guards verified');
}
