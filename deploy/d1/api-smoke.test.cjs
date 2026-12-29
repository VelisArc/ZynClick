const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, readFileSync, unlinkSync, rmdirSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const test = require('node:test');

test('API starts against D1 HTTP and supports registration and login', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zynclick-d1-test-'));
  const file = join(dir, 'test.db');
  const db = new DatabaseSync(file);
  for (const name of ['0001_initial.sql', '0002_revision.sql']) {
    db.exec(readFileSync(join(__dirname, 'migrations', name), 'utf8'));
  }
  db.close();
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, [
    '--require', join(__dirname, 'test-support/mock-cloudflare.cjs'),
    resolve(__dirname, '../../apps/api/dist/server.js'),
  ], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DATABASE_PROVIDER: 'd1', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
      CLOUDFLARE_DATABASE_ID: '142232a7-0bf7-4ec6-94d2-0c19ef2f7dd5',
      CLOUDFLARE_D1_TOKEN: 'test', ZYNCLICK_TEST_D1_FILE: file,
      JWT_SECRET: 'test-only-jwt-secret-0123456789abcdef',
      RECOVERY_API_KEY_SECRET: 'test-only-recovery-secret-0123456789abcdef',
      REQUIRE_DB_ON_STARTUP: 'true', REDIS_URL: 'redis://127.0.0.1:1',
      REDIS_STARTUP_TIMEOUT_MS: '1000', WEBSITE_COMPLIANCE_MONITOR_ENABLED: 'false',
      OPTIMIZER_CALIBRATION_ENABLED: 'false', OPTIMIZER_OFFLINE_RETRAIN_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', d => { output = (output + d).slice(-10000); });
  child.stderr.on('data', d => { output = (output + d).slice(-10000); });
  const base = 'http://127.0.0.1:' + port;
  try {
    let health;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error('API exited: ' + output);
      try {
        const res = await fetch(base + '/health');
        if (res.ok) { health = await res.json(); break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(health?.database, 'connected', output);
    const post = async (path, body) => {
      const res = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.ok(res.ok && data.success, JSON.stringify(data));
    };
    const credentials = { email: 'smoke@example.com', password: 'test-password-123' };
    await post('/api/auth/register', {
      ...credentials, name: 'Smoke Test', accept_terms: true, accept_privacy: true, accept_cookie_policy: true,
    });
    await post('/api/auth/login', credentials);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (existsSync(file + suffix)) unlinkSync(file + suffix);
    }
    rmdirSync(dir);
  }
});
