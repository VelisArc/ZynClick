import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

test('production build contains the proxy, bundled sanitizer and shared styles', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const temp = mkdtempSync(path.join(tmpdir(), 'zynclick-build-test-'));
  try {
    const dest = path.join(temp, 'deploy', 'cloudflare');
    mkdirSync(dest, { recursive: true });
    cpSync(path.join(root, 'legacy-frontend'), path.join(temp, 'legacy-frontend'), { recursive: true });
    for (const name of ['build.mjs','prepare-html.mjs','prepare-policy.mjs','prepare-shared.mjs','prepare-workspace.mjs','prepare-content.mjs','prepare-presentation.mjs','prepare-design-system.mjs','api-proxy.mjs','_headers']) {
      cpSync(path.join(root, 'deploy', 'cloudflare', name), path.join(dest, name));
    }
    execFileSync(process.execPath, [path.join(dest, 'build.mjs')], {
      env: { ...process.env, PUBLIC_API_URL: 'https://zynclick-api.onrender.com' }, stdio: 'pipe'
    });
    const read = name => readFileSync(path.join(dest, 'dist', name), 'utf8');
    assert.equal(JSON.parse(read('_routes.json')).include[0], '/api/*');
    assert.match(read('_worker.js'), /https:\/\/zynclick-api\.onrender\.com/);
    assert.match(read('app-config.js'), /"SAME_ORIGIN_API":true/);
    assert.match(read('script.js'), /license DOMPurify/);
    for (const page of ['index.html','login.html','publisher-dashboard.html','privacy-policy.html','features.html']) {
      const html = read(page);
      assert.match(html, /script\.js\?v=[a-f0-9]{12}/, page);
      assert.doesNotMatch(html, /vendor\/purify\.min\.js/, page);
      assert.doesNotMatch(html, /auth-policy-styles\.css/, page);
    }
    assert.match(read('login.html'), /landingHeader/);
    assert.match(read('features.html'), /landingHeader/);
    assert.match(read('privacy-policy.html'), /app\.css\?v=[a-f0-9]{12}/);
    assert.match(read('publisher-dashboard.html'), /app\.css\?v=[a-f0-9]{12}/);
    assert.match(read('publisher-dashboard.html'), /class="workspace-pending"/);
    assert.doesNotMatch(read('publisher-dashboard.html'), /(?:workspace-theme|experience|presentation)\.css/);
    assert.match(read('publisher-dashboard.html'), /workspace-boot\.js\?v=[a-f0-9]{12}/);
    assert.match(read('_headers'), /\/publisher-dashboard\n  Cache-Control: no-store/);
    assert.doesNotMatch(read('index.html'), /class="workspace-pending"/);
    const home = read('index.html');
    assert.match(home, /app\.css\?v=[a-f0-9]{12}/);
    assert.match(read('app.css'), /--ui-canvas/);
    assert.match(home, /Operational policy instructions/);
    const links = [...home.matchAll(/href="([\w-]+\.html)#(policy-section-[\w-]+)"/g)];
    assert.ok(links.length > 10);
    for (const [, page, id] of links) assert.ok(read(page).includes('id="' + id + '"'), page + '#' + id);
    assert.match(read('workspace-boot.css'), /prefers-reduced-motion/);
    assert.doesNotMatch(read('script.js').split('function workspaceNavigationGroups(role){')[1].split('const APP_SHELL_BREAKPOINT')[0], /Support|Workflows|Errors|Policies/);
  } finally {
    if (path.dirname(temp) === tmpdir() && path.basename(temp).startsWith('zynclick-build-test-')) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
});
