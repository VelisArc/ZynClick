const { DatabaseSync } = require('node:sqlite');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { Prisma } = require('@prisma/client');

function checkSchemaDrift() {
  const db = new DatabaseSync(':memory:');
  try {
    const dir = path.join(__dirname, 'migrations');
    for (const file of readdirSync(dir).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
      db.exec(readFileSync(path.join(dir, file), 'utf8'));
    }
    const missing = [];
    for (const model of Prisma.dmmf.datamodel.models) {
      const table = model.dbName || model.name;
      const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
      for (const field of model.fields.filter(field => field.kind !== 'object')) {
        const column = field.dbName || field.name;
        if (!columns.has(column)) missing.push(table + '.' + column);
      }
    }
    return missing;
  } finally { db.close(); }
}

if (require.main === module) {
  const missing = checkSchemaDrift();
  if (missing.length) { console.error('Missing D1 columns:', missing.join(', ')); process.exitCode = 1; }
  else console.log('D1 schema contains all Prisma scalar columns.');
}
module.exports = { checkSchemaDrift };
