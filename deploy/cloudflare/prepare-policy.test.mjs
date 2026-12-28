import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { policyGroups, policyHomeCss, preparePolicyHtml } from './prepare-policy.mjs';

const read = name => readFile(new URL('../../legacy-frontend/' + name, import.meta.url), 'utf8');
const home = await read('index.html');
const policies = ['policy-center.html', ...policyGroups.flatMap(group => group.links.map(([, file]) => file))];

test('homepage lists every published policy in the directory', () => {
  const directory = home.match(/<section class="landing-section policy-directory"[\s\S]*?<\/section>/)?.[0];
  assert.ok(directory);
  for (const file of policies) assert.ok(directory.includes(`href="${file}"`), file);
});

test('all policy pages retain their content and use the homepage chrome', async () => {
  for (const file of policies) {
    const source = await read(file);
    const result = preparePolicyHtml(source, home);
    assert.match(result, /<body data-page="policy" class="landing-page policy-page">/);
    assert.match(result, /class="site-header landing-header"/);
    assert.match(result, /class="site-footer landing-footer"/);
    assert.match(result, /href="index\.html#policy-library"/);
    assert.match(result, /href="\/policy-home\.css"/);
    assert.match(result, /href="\/policy\.css"/);
    assert.equal((result.match(/<header\b/g) || []).length, 1, file);
    assert.equal((result.match(/<footer\b/g) || []).length, 1, file);
    for (const heading of source.matchAll(/<h[12]>([\s\S]*?)<\/h[12]>/g)) {
      assert.ok(result.includes(heading[0]), `${file}: ${heading[0]}`);
    }
  }
});

test('home styles are scoped to policy pages and dashboard has no policy library', async () => {
  assert.match(policyHomeCss(await read('home.css')), /body\[data-page="policy"\] \.landing-header/);
  const settings = await read('settings.html');
  const script = await read('script.js');
  assert.doesNotMatch(settings, /data-workspace-(?:tab-target|panel)="policies"/);
  assert.doesNotMatch(script, /href:'policy-center\.html',icon:'policies'/);
  assert.doesNotMatch(script, /page==='policy'&&hasActiveSession\(\)&&currentSessionRole\(\)/);
});
