const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = join(__dirname, '..', 'src', 'tests');
const files = readdirSync(dir).filter(name => name.endsWith('.test.ts')).sort().map(name => join(dir, name));
if (!files.length) throw new Error('No API tests found');
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1', ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
