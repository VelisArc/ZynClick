import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../legacy-frontend/script.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = section('function errMsg(', 'function extractRetryAfterSeconds(') + '\n' +
  section('async function request(', 'const CREATIVE_ASSET_LIBRARY') + '\n({ request, errMsg });';

function client(response) {
  return vm.runInNewContext(code, {
    fetch: async () => response, FormData, USE_SAME_ORIGIN_API: true, ACTIVE_API_BASE: '',
    window: { location: { hostname: 'zynclick.pages.dev' } },
    joinApiUrl: (_, path) => path, isNetworkFetchError: () => false
  });
}
test('HTML error pages never appear in notifications or masquerade as API data', async () => {
  for (const status of [200, 503]) {
    const { request, errMsg } = client(new Response('<!DOCTYPE html><html><body>Proxy error</body></html>', {
      status, headers: { 'Content-Type': 'text/html' }
    }));
    await assert.rejects(request('/api/auth/me', { auth: false }), error => error.status === 502);
    assert.doesNotMatch(errMsg({ payload: '<!DOCTYPE html><html>Proxy error</html>' }), /<html|doctype/i);
  }
});
test('JSON API responses remain available', async () => {
  const { request } = client(Response.json({ data: { id: 'test' } }));
  assert.equal((await request('/api/auth/me', { auth: false })).data.id, 'test');
});
