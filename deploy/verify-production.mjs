// Run after rollout with PRODUCTION_API_URL and optionally EXPECTED_RELEASE_REVISION.
const base = new URL(process.env.PRODUCTION_API_URL || 'https://invalid.example');
if (!process.env.PRODUCTION_API_URL || base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
  throw new Error('PRODUCTION_API_URL must be an HTTPS base URL without credentials, query or fragment');
}
const expected = process.env.EXPECTED_RELEASE_REVISION || '';
const attempts = 5;
let failure;
for (let attempt = 1; attempt <= attempts; attempt += 1) {
  try {
    const get = async (path) => {
      const url = new URL(base);
      url.pathname = url.pathname.replace(/\/$/, '') + path;
      const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
      return response.json();
    };
    const [health, ready] = await Promise.all([get('/health'), get('/ready')]);
    if (health.status !== 'ok' || ready.ready !== true) throw new Error('API is not live and ready');
    if (expected && health.revision !== expected) throw new Error('Release revision does not match');
    console.log(JSON.stringify({ status: 'verified', revision: health.revision || null, checked_at: new Date().toISOString() }));
    process.exit(0);
  } catch (error) {
    failure = error;
    console.error(`Attempt ${attempt}/${attempts}: ${error.message}`);
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}
console.error(`Production verification failed: ${failure?.message}`);
process.exitCode = 1;
