import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = name => readFileSync(new URL('../../legacy-frontend/' + name, import.meta.url), 'utf8');

test('legacy styles contain no mixed-encoding appendix or global square override', () => {
  const css = read('styles.css');
  assert.ok(!css.includes('\0'));
  assert.doesNotMatch(css, /body \.site-header,\s*body \.app-topbar,[\s\S]*?body \.brand-mark-integrated\s*\{\s*border-radius:\s*0\s*!important/);
});
test('workspace surfaces and headings use the shared theme', () => {
  const css = read('workspace-theme.css');
  assert.match(css, /background: #fff !important/);
  assert.match(css, /font-family: Outfit, "Segoe UI", sans-serif !important/);
  assert.doesNotMatch(read('publisher-dashboard.html'), /Keep policy pages live/);
});
