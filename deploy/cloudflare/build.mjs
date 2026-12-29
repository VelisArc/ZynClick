import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { allowApiInCsp, prepareHtml } from './prepare-html.mjs';
import { policyHomeCss, preparePolicyHtml } from './prepare-policy.mjs';
import { publicHomeCss, prepareSharedHtml } from './prepare-shared.mjs';
import { prepareWorkspaceHtml, versionAssets } from './prepare-workspace.mjs';
import { annotatePolicyHeadings, cleanWorkspaceDashboard, policyFiles, policyInstructions, prepareHomePolicyDirectory } from './prepare-content.mjs';
import { preparePresentationHtml, preparePresentationScript } from './prepare-presentation.mjs';
import { compileDesignSystem, consolidateStyles, consolidateWorkflowPages } from './prepare-design-system.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = path.join(root, 'legacy-frontend');
const output = path.join(root, 'deploy/cloudflare/dist');
const api = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
let apiUrl;
try { apiUrl = new URL(api); } catch { /* validated below */ }
if (!apiUrl || apiUrl.protocol !== 'https:' || apiUrl.username || apiUrl.password || apiUrl.pathname !== '/' || apiUrl.search || apiUrl.hash) {
  throw new Error('Set PUBLIC_API_URL to the HTTPS Render backend URL.');
}
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const homeHtml = await readFile(path.join(source, 'index.html'), 'utf8');
const policyPages = await Promise.all(policyFiles.map(async file => {
  const html = await readFile(path.join(source, file), 'utf8');
  const title = (html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || file).replace(/<[^>]*>/g, '').trim();
  return { file, title, sections: annotatePolicyHeadings(html).sections, instructions: policyInstructions(html) };
}));
const homeCss = await readFile(path.join(source, 'home.css'), 'utf8');
const design = await compileDesignSystem(source, homeCss);
const vendor = await readFile(path.join(source, 'assets/vendor/purify.min.js'), 'utf8');
const script = preparePresentationScript(await readFile(path.join(source, 'script.js'), 'utf8'));
const bundle = vendor + '\n;\n' + script;
const bundleVersion = createHash('sha256').update(bundle).digest('hex').slice(0, 12);
const entries = await readdir(source, { withFileTypes: true });
const versions = { 'script.js': bundleVersion };
const workspaceScripts = ['app-shell-boot.js', 'workspace-boot.js', 'bulk-delivery-schedule.js', 'campaign-alerts.js', 'campaign-forecast.js', 'creative-preflight.js', 'creative-variant-comparison.js',
  'campaign-portfolio.js', 'publisher-inventory-report.js', 'conversion-attribution.js', 'conversion-keys.js',
  'conversion-csv.js', 'conversion-import.js', 'conversion-webhooks.js', 'support-knowledge.js', 'traffic-review-cases.js'];
const fingerprint = content => createHash('sha256').update(content).digest('hex').slice(0, 12);
for (const entry of entries) {
  if (entry.isFile() && (entry.name.endsWith('.css') || workspaceScripts.includes(entry.name))) {
    versions[entry.name] = fingerprint(await readFile(path.join(source, entry.name)));
  }
}
versions['policy-home.css'] = fingerprint(policyHomeCss(homeCss));
versions['public-home.css'] = fingerprint(publicHomeCss(homeCss));
for (const entry of entries) {
  if (['auth-policy-styles.css','zynclick-premium.css'].includes(entry.name)) continue;
  if (entry.isFile() && (/\.(html|css)$/.test(entry.name) || workspaceScripts.includes(entry.name) ||
      ['script.js','sw.js','site.webmanifest','robots.txt','sitemap.xml','ads.txt','zynclick-mark.png'].includes(entry.name))) {
    const inputPath = path.join(source, entry.name);
    const outputPath = path.join(output, entry.name);
    if (entry.name.endsWith('.html')) {
      let html = await readFile(inputPath, 'utf8');
      if (entry.name === 'index.html') html = prepareHomePolicyDirectory(html, policyPages);
      else if (policyFiles.includes(entry.name)) html = annotatePolicyHeadings(html).html;
      html = cleanWorkspaceDashboard(html, entry.name);
      if (!/href=["']\/experience\.css(?:\?[^"']*)?["']/i.test(html)) {
        html = html.replace(/<\/head>/i, '<link rel="stylesheet" href="/experience.css">\n</head>');
      }
      const shared = prepareWorkspaceHtml(prepareSharedHtml(preparePolicyHtml(html, homeHtml), homeHtml, entry.name));
      const prepared = prepareHtml(preparePresentationHtml(shared), api)
        .replace(/<script\b[^>]*src=["'][^"']*\/assets\/vendor\/purify\.min\.js[^"']*["'][^>]*>\s*<\/script>/gi, '')
        .replace(/(src=["']\/?script\.js)(?:\?[^"']*)?(["'])/gi, `$1?v=${bundleVersion}$2`);
      await writeFile(outputPath, consolidateStyles(versionAssets(prepared, versions), design.version));
    } else {
      await cp(inputPath, outputPath);
    }
  } else if (entry.isDirectory() && ['assets','workflows'].includes(entry.name)) {
    await cp(path.join(source, entry.name), path.join(output, entry.name), { recursive: true });
  }
}
await writeFile(path.join(output, 'app.css'), design.css);
await consolidateWorkflowPages(path.join(output, 'workflows'), design.version);
await writeFile(path.join(output, 'policy-home.css'), policyHomeCss(homeCss));
await writeFile(path.join(output, 'public-home.css'), publicHomeCss(homeCss));
await writeFile(path.join(output, 'script.js'), bundle);
const worker = await readFile(path.join(root, 'deploy/cloudflare/api-proxy.mjs'), 'utf8');
await writeFile(path.join(output, '_worker.js'), worker.replace('export function createApiHandler', 'function createApiHandler').replace("'https://api-placeholder.invalid'", JSON.stringify(apiUrl.origin)));
await writeFile(path.join(output, '_routes.json'), JSON.stringify({ version: 1, include: ['/api/*','/health'], exclude: [] }));
const config = { API_BASE_URL: api, PUBLIC_API_URL: api, SAME_ORIGIN_API: true, API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', API_BASE_FALLBACKS: process.env.API_FALLBACK_URLS || '', PUBLIC_API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL || '' };
for (const key of ['API_KEY','AUTH_DOMAIN','PROJECT_ID','STORAGE_BUCKET','MESSAGING_SENDER_ID','APP_ID','MEASUREMENT_ID']) config['PUBLIC_FIREBASE_' + key] = process.env['PUBLIC_FIREBASE_' + key] || '';
await writeFile(path.join(output, 'app-config.js'), 'window.ZYNCLICK_CONFIG=Object.assign({},window.ZYNCLICK_CONFIG||{},' + JSON.stringify(config) + ');\n');
const headers = await readFile(path.join(root, 'deploy/cloudflare/_headers'), 'utf8');
const pageHeaders = entries.filter(entry => entry.isFile() && entry.name.endsWith('.html'))
  .map(entry => `${entry.name === 'index.html' ? '/' : '/' + entry.name.slice(0, -5)}\n  Cache-Control: no-store, no-cache, must-revalidate, max-age=0\n`).join('\n');
await writeFile(path.join(output, '_headers'), headers.replace(/^(\s*Content-Security-Policy:.*)$/gim, line => allowApiInCsp(line, api)) + '\n' + pageHeaders);
console.log('Cloudflare Pages output:', output);
