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
    const initialAlreadyApplied = name === '0001_initial.sql' && runtime.initialTables.every(t => names.has(t));
    const revisionAlreadyApplied = name === '0002_revision.sql' && names.has('_zynclick_revision') &&
      names.has('zynclick_guard') && runtime.initialTables.every(t =>
        ['insert', 'update', 'delete'].every(op => names.has(`zynclick_${t}_${op}`)));
    let scheduleAlreadyApplied = false;
    if (name === '0003_campaign_delivery_schedule.sql') {
      const [columns] = await batch([run('PRAGMA table_info("campaigns")')]);
      const column = columns.find(c => c.name === 'delivery_schedule');
      if (column && (String(column.type).toUpperCase() !== 'TEXT' || Number(column.notnull) !== 0)) {
        throw new Error('Incompatible D1 delivery_schedule column; review before migration');
      }
      scheduleAlreadyApplied = Boolean(column);
    }
    let pauseAlreadyApplied = false;
    if (name === '0005_publisher_pause.sql') {
      const [columns] = await batch([run('PRAGMA table_info("ad_units")')]);
      const column = columns.find(c => c.name === 'publisher_paused');
      if (column && (String(column.type).toUpperCase() !== 'BOOLEAN' || Number(column.notnull) !== 1)) {
        throw new Error('Incompatible D1 publisher_paused column; review before migration');
      }
      pauseAlreadyApplied = Boolean(column);
    }
    let domainPolicyAlreadyApplied = false;
    if (name === '0009_inventory_domain_policy.sql') {
      const [columns] = await batch([run('PRAGMA table_info("campaigns")')]);
      const column = columns.find(c => c.name === 'inventory_domain_policy');
      if (column && (String(column.type).toUpperCase() !== 'TEXT' || Number(column.notnull) !== 0)) {
        throw new Error('Incompatible D1 inventory_domain_policy column; review before migration');
      }
      domainPolicyAlreadyApplied = Boolean(column);
    }
    let frequencyPolicyAlreadyApplied = false;
    if (name === '0010_campaign_frequency_policy.sql') {
      const [columns] = await batch([run('PRAGMA table_info("campaigns")')]);
      const column = columns.find(c => c.name === 'frequency_policy');
      if (column && (String(column.type).toUpperCase() !== 'TEXT' || Number(column.notnull) !== 0)) {
        throw new Error('Incompatible D1 frequency_policy column; review before migration');
      }
      frequencyPolicyAlreadyApplied = Boolean(column);
    }
    let dailySpendAlreadyApplied = false;
    if (name === '0013_campaign_daily_spend.sql') {
      const [columns] = await batch([run('PRAGMA table_info("campaigns")')]);
      const expected = [
        ['daily_spend_limit', 'REAL', 0], ['daily_spend_day', 'TEXT', 0], ['daily_spend_amount', 'REAL', 1],
      ];
      const found = expected.map(([name]) => columns.find(c => c.name === name));
      if (found.some(Boolean)) {
        if (found.some((column, index) => !column || String(column.type).toUpperCase() !== expected[index][1] ||
            Number(column.notnull) !== expected[index][2]) || String(found[2].dflt_value) !== '0') {
          throw new Error('Incompatible or partial D1 daily spend columns; review before migration');
        }
        dailySpendAlreadyApplied = true;
      }
    }
    if (name === '0001_initial.sql' && !initialAlreadyApplied && runtime.initialTables.some(t => names.has(t))) {
      throw new Error('Partial D1 schema found; review before migration');
    }
    if (name === '0002_revision.sql' && names.has('_zynclick_revision') && !revisionAlreadyApplied) {
      throw new Error('Partial D1 revision migration found');
    }
    // Each statement is separated by a blank line. Keep trigger bodies intact.
    const statements = initialAlreadyApplied || revisionAlreadyApplied || scheduleAlreadyApplied || pauseAlreadyApplied || domainPolicyAlreadyApplied || frequencyPolicyAlreadyApplied || dailySpendAlreadyApplied ? [] :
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
