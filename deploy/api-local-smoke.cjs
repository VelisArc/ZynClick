const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function main() {
  const port = await availablePort();
  const child = spawn(process.execPath, [path.join(__dirname, '../apps/api/dist/server.js')], {
    env: { ...process.env, DOTENV_CONFIG_PATH: path.join(__dirname, '.smoke-no-env'),
      NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1',
      DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test?connect_timeout=1',
      DATABASE_URL_FALLBACK: '', DATABASE_URL_EXTERNAL: '', DATABASE_URL_ALTERNATES: '',
      REDIS_URL: 'redis://127.0.0.1:1', REDIS_STARTUP_TIMEOUT_MS: '1000',
      WEBSITE_COMPLIANCE_MONITOR_ENABLED: 'false', OPTIMIZER_CALIBRATION_ENABLED: 'false',
      OPTIMIZER_OFFLINE_RETRAIN_ENABLED: 'false',
      REQUIRE_DB_ON_STARTUP: 'false', REQUIRE_FIREBASE_ON_STARTUP: 'false',
      REQUIRE_ADMIN_BOOTSTRAP: 'false', KAFKA_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  const capture = chunk => { output = (output + chunk).slice(-3500); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  try {
    const base = `http://127.0.0.1:${port}`;
    let health;
    for (let i = 0; i < 90; i++) {
      if (child.exitCode !== null) throw new Error(`Server exited ${child.exitCode}`);
      try { health = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) }); break; } catch {}
      await delay(500);
    }
    if (!health?.ok) throw new Error('Health check failed');
    const logout = await fetch(base + '/api/auth/logout', { method: 'POST' });
    const profile = await fetch(base + '/api/auth/me');
    if (!logout.ok || profile.status !== 401) throw new Error('Authentication smoke check failed');
    console.log('API health, logout and protected profile checks passed.');
  } catch (error) {
    console.error(error.message, output);
    process.exitCode = 1;
  } finally {
    child.kill();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
