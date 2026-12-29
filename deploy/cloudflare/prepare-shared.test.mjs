import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareSharedHtml, publicHomeCss } from './prepare-shared.mjs';

const read = name => readFileSync(new URL('../../legacy-frontend/' + name, import.meta.url), 'utf8');
const home = read('index.html');
test('public and account pages share the homepage navigation and footer', () => {
  for (const name of ['features.html','how-it-works.html','pricing.html','trust-safety.html','contact.html','integrations.html','login.html','signup.html']) {
    const html = prepareSharedHtml(read(name), home, name);
    assert.match(html, /id="landingHeader"/, name);
    assert.match(html, /class="site-footer landing-footer"/, name);
    assert.match(html, /href="index.html#product-demo"/, name);
    assert.doesNotMatch(html, /auth-policy-styles\.css/, name);
    assert.match(html, /workspace-theme\.css/, name);
    assert.equal((html.match(/<main\b/gi) || []).length, 1, name);
  }
});
test('workspace gets the shared theme without replacing its navigation', () => {
  const html = prepareSharedHtml(read('publisher-dashboard.html'), home, 'publisher-dashboard.html');
  assert.match(html, /workspace-theme\.css/);
  assert.doesNotMatch(html, /id="landingHeader"/);
  assert.match(publicHomeCss(read('home.css')), /body\.landing-page/);
});
