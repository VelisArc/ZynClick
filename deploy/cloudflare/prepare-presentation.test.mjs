import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preparePresentationHtml, preparePresentationScript } from './prepare-presentation.mjs';

test('static and workspace branding use the original full wordmark', () => {
  const html = '<head><link rel="icon" href="/zynclick-mark.png?v=1"></head><body><a class="brand"><span class="brand-mark"><img src="/zynclick-mark.png" alt=""></span><span class="brand-text">ZynClick</span></a></body>';
  const prepared = preparePresentationHtml(html);
  assert.doesNotMatch(prepared, /zynclick-mark|class="brand-mark"/);
  assert.match(prepared, /assets\/brand\/wordmark\.png/);
  assert.match(prepared, /presentation\.css/);
  const script = readFileSync(new URL('../../legacy-frontend/script.js', import.meta.url), 'utf8');
  const result = preparePresentationScript(script);
  assert.doesNotMatch(result, /BRAND_MARK_ASSET/);
  assert.match(result, /brand-wordmark">ZynClick/);
  new Function(result);
});

test('workspace loader contains transparent, accessible decorative motion', () => {
  const html = '<head></head><div class="workspace-boot-progress" aria-hidden="true"></div>';
  const prepared = preparePresentationHtml(html);
  assert.match(prepared, /aria-hidden="true"><svg/);
  assert.match(prepared, /boot-orbit-outer/);
  const css = readFileSync(new URL('../../legacy-frontend/presentation.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /background: transparent !important/);
});
