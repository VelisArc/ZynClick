const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

const result = spawnSync(process.execPath, ['--test', resolve(__dirname, '../../../deploy/d1/api-smoke.test.cjs')], {
    stdio: 'inherit',
    env: { ...process.env, ZYNCLICK_SDK_SMOKE: '1' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
