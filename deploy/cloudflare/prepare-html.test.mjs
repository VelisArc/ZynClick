import test from 'node:test';
import assert from 'node:assert/strict';
import { allowApiInCsp, prepareHtml } from './prepare-html.mjs';

const api = 'https://zynclick-api.onrender.com';

test('routes first-party ad tags to the API with query and attributes intact', () => {
  const html = '<script src="/ad.js?site_code=ABC" data-slot="home"></script><script src="https://other.example/ad.js"></script>';
  assert.equal(prepareHtml(html, api), `<script src="${api}/ad.js?site_code=ABC" data-slot="home"></script><script src="https://other.example/ad.js"></script>`);
});

test('allows the API in existing CSP directives without duplicating it', () => {
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; connect-src 'self' https://example.com">`;
  const result = prepareHtml(html, api);
  assert.match(result, /script-src 'self' https:\/\/zynclick-api\.onrender\.com/);
  assert.match(result, /connect-src 'self' https:\/\/example\.com https:\/\/zynclick-api\.onrender\.com/);
  assert.equal(prepareHtml(result, api), result);
  assert.equal(allowApiInCsp(`script-src 'self' ${api}`, api), `script-src 'self' ${api}`);
});
