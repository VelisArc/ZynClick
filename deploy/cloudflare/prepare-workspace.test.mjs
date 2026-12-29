import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { prepareWorkspaceHtml, versionAssets } from './prepare-workspace.mjs';

test('only protected pages hide legacy markup during verification', () => {
  const html = '<html><head></head><body data-page="publisher-dashboard"><header>Legacy</header></body></html>';
  const prepared = prepareWorkspaceHtml(html);
  assert.match(prepared, /class="workspace-pending"/);
  assert.match(prepared, /id="workspaceBootStatus"/);
  assert.match(prepared, /workspace-boot\.css/);
  assert.equal(prepareWorkspaceHtml(html.replace('publisher-dashboard', 'home')), html.replace('publisher-dashboard', 'home'));
  assert.equal(versionAssets('<link href="/styles.css?v=old"><script src="workspace-boot.js"></script>',
    { 'styles.css':'abc123', 'workspace-boot.js':'def456' }), '<link href="/styles.css?v=abc123"><script src="workspace-boot.js?v=def456"></script>');
});

test('boot status offers recovery and is removed when the workspace is ready', () => {
  const script = readFileSync(new URL('../../legacy-frontend/workspace-boot.js', import.meta.url), 'utf8');
  const message = { textContent: '' };
  let timer, removed = false, pending = true, cleared = false;
  const window = { setTimeout: fn => { timer = fn; return 1; }, clearTimeout: () => { cleared = true; } };
  const document = { querySelector: () => message, body: { classList: { remove: () => { pending = false; } } }, getElementById: () => ({ remove: () => { removed = true; } }) };
  vm.runInNewContext(script, { window, document });
  timer();
  assert.match(message.textContent, /Reload/);
  window.ZynWorkspaceBoot.ready();
  assert.ok(cleared && removed && !pending);
});
