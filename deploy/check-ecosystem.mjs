import { spawn, spawnSync } from 'node:child_process';

// Run independent checks without requiring external services.
const checks = [
  ['sdk tests', 'npm run test --workspace @zynclick/sdk'],
  ['api tests', 'npm run test --workspace apps/api'],
  ['api typecheck', 'node node_modules/typescript/bin/tsc --noEmit -p apps/api/tsconfig.json'],
  ['api lint', 'npm run lint --workspace apps/api'],
  ['api build', 'npm run build --workspace apps/api'],
  ['web typecheck', 'npx tsc --noEmit -p apps/web/tsconfig.json'],
  ['web lint', 'npm run lint --workspace apps/web'],
  ['static site', 'node deploy/validate-static-site.mjs'],
  ['d1 schema drift', 'node deploy/d1/check-schema-drift.cjs'],
  ['cloudflare tests', 'node --test deploy/cloudflare/*.test.mjs deploy/cloudflare/*.test.cjs'],
  ['d1 tests', 'node --test deploy/d1/*.test.mjs deploy/d1/*.test.cjs'],
  ['amplify tests', 'node --test deploy/amplify/*.test.mjs'],
];

async function runCheck([name, command]) {
  return new Promise((resolve) => {
    console.log(`[RUN] ${name}`);
    const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill();
      }
      resolve({ name, code: 1, output: `Check timed out.\n${output}` });
    }, 120000);
    const append = (chunk) => { output = (output + chunk.toString()).slice(-100000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => { clearTimeout(timer); resolve({ name, code: 1, output: error.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!timedOut) resolve({ name, code: code ?? 1, output });
    });
  });
}

let failed = false;
const results = [];
for (let i = 0; i < checks.length; i += 2) {
  results.push(...await Promise.all(checks.slice(i, i + 2).map(runCheck)));
}
for (const result of results) {
  console.log(`\n[${result.code === 0 ? 'PASS' : 'FAIL'}] ${result.name}`);
  if (result.code !== 0) {
    failed = true;
    console.log(result.output);
  }
}
process.exitCode = failed ? 1 : 0;
