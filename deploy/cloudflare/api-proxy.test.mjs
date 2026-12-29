import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiHandler } from './api-proxy.mjs';

const site = 'https://zynclick.pages.dev';
const api = 'https://zynclick-api.onrender.com';

test('forwards login and subsequent session cookies through the fixed API origin', async () => {
  const calls = [];
  const handler = createApiHandler(api, async request => {
    calls.push({ url: request.url, method: request.method, cookie: request.headers.get('cookie'), body: await request.text() });
    return Response.json({ success: true }, { headers: { 'Set-Cookie': 'zynclick_token=test; Domain=onrender.com; Path=/; Secure; HttpOnly; SameSite=Strict' } });
  });
  const login = await handler(new Request(site + '/api/auth/login?source=web', {
    method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: '{"email":"test@example.com"}'
  }));
  assert.equal(calls[0].url, api + '/api/auth/login?source=web');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body, '{"email":"test@example.com"}');
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  assert.match(login.headers.get('set-cookie'), /SameSite=Strict/);
  assert.doesNotMatch(login.headers.get('set-cookie'), /Domain=/i);
  assert.equal(login.headers.get('cache-control'), 'no-store');
  await handler(new Request(site + '/api/auth/me', { headers: { Cookie: 'zynclick_token=test' } }));
  assert.equal(calls[1].cookie, 'zynclick_token=test');
});

test('rejects cross-origin mutations and never proxies arbitrary paths', async () => {
  let called = false;
  const handler = createApiHandler(api, async () => { called = true; return new Response(); });
  assert.equal((await handler(new Request(site + '/api/auth/logout', { method: 'POST', headers: { Origin: 'https://evil.example' } }))).status, 403);
  assert.equal((await handler(new Request(site + '/other'))).status, 404);
  assert.equal(called, false);
  assert.throws(() => createApiHandler('http://example.com'));
});

test('returns a non-cacheable JSON error when the upstream is unavailable', async () => {
  const handler = createApiHandler(api, async () => { throw new Error('offline'); });
  const response = await handler(new Request(site + '/api/auth/me'));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).success, false);
});

test('routes health checks to the backend without permitting health mutations', async () => {
  let target;
  const handler = createApiHandler(api, async request => { target = request.url; return Response.json({ status: 'ok' }); });
  assert.equal((await handler(new Request(site + '/health'))).status, 200);
  assert.equal(target, api + '/health');
  assert.equal((await handler(new Request(site + '/health', { method: 'POST' }))).status, 404);
});
