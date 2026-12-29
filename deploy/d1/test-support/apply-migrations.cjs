const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');

module.exports = function applyTestMigrations(db) {
  const dir = path.join(__dirname, '..', 'migrations');
  for (const name of readdirSync(dir).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
    db.exec(readFileSync(path.join(dir, name), 'utf8'));
  }
};
