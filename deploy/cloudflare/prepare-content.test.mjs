import test from 'node:test';
import assert from 'node:assert/strict';
import { annotatePolicyHeadings, cleanWorkspaceDashboard, policyInstructions, prepareHomePolicyDirectory } from './prepare-content.mjs';

test('policy sections receive stable, unique deep links without indexing the directory', () => {
  const source = '<main><h2>Safety &amp; Privacy</h2><h3>Safety</h3><h3>Safety</h3><section id="policy-library"><h2>Directory</h2></section></main>';
  const first = annotatePolicyHeadings(source);
  assert.deepEqual(first.sections.map(s => s.id), ['policy-section-safety-privacy', 'policy-section-safety', 'policy-section-safety-2']);
  assert.deepEqual(annotatePolicyHeadings(first.html).sections, first.sections);
  assert.match(first.html, /id="policy-section-safety-2"/);
});

test('homepage exposes policy instructions and links without injecting markup', () => {
  const source = '<main><h2>Controls</h2><ul><li>Review &amp; verify.</li><li><a href="x">Directory</a></li></ul></main>';
  const sections = annotatePolicyHeadings(source).sections;
  const instructions = policyInstructions(source);
  const home = prepareHomePolicyDirectory('<section id="policy-library">old</section>', [
    { file: 'policy-center.html', title: 'Policy Center', sections, instructions }
  ]);
  assert.match(home, /policy-center.html#policy-section-controls/);
  assert.match(home, /Review &amp; verify\./);
  assert.doesNotMatch(home, /<li>Directory/);
});

test('dashboard shortcuts to support and policy review are removed', () => {
  const input = '<a href="x">Open Tickets</a><a href="y">Review Compliance</a><a href="z">View reports</a>';
  assert.equal(cleanWorkspaceDashboard(input, 'admin-dashboard.html'), '<a href="z">View reports</a>');
  assert.equal(cleanWorkspaceDashboard(input, 'other.html'), input);
});
