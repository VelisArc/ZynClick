import { readFile, writeFile } from 'node:fs/promises';

const initial = await readFile(new URL('./migrations/0001_initial.sql', import.meta.url), 'utf8');
const tables = [...initial.matchAll(/CREATE TABLE "(\w+)"/g)].map(m => m[1]);
const sql = [
  'CREATE TABLE _zynclick_revision (table_name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL);',
  `INSERT INTO _zynclick_revision (table_name, revision) VALUES ${tables.map(t => `('${t}', 0)`).join(', ')};`,
  'CREATE TABLE _zynclick_commit_guard (table_name TEXT NOT NULL, expected INTEGER NOT NULL);',
  `CREATE TRIGGER zynclick_guard BEFORE INSERT ON _zynclick_commit_guard BEGIN
    SELECT CASE WHEN NEW.expected IS NOT (SELECT revision FROM _zynclick_revision WHERE table_name = NEW.table_name)
      THEN RAISE(ABORT, 'ZYNCLICK_CONCURRENT_UPDATE') END;
  END;`,
];
for (const table of tables) for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
  sql.push(`CREATE TRIGGER zynclick_${table}_${operation.toLowerCase()} AFTER ${operation} ON "${table}" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = '${table}';
  END;`);
}
await writeFile(new URL('./migrations/0002_revision.sql', import.meta.url), sql.join('\n\n') + '\n');
