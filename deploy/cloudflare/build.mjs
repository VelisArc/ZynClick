import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowApiInCsp, prepareHtml } from './prepare-html.mjs';
import { policyHomeCss, preparePolicyHtml } from './prepare-policy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = path.join(root, 'legacy-frontend');
const output = path.join(root, 'deploy/cloudflare/dist');
const api = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
let apiUrl;
try { apiUrl = new URL(api); } catch { /* validated below */ }
if (!apiUrl || apiUrl.protocol !== 'https:' || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
  throw new Error('Set PUBLIC_API_URL to the HTTPS Render backend URL.');
}
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const homeHtml = await readFile(path.join(source, 'index.html'), 'utf8');
const homeCss = await readFile(path.join(source, 'home.css'), 'utf8');
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (entry.isFile() && (/\.(html|css)$/.test(entry.name) || ['script.js','app-shell-boot.js','sw.js','site.webmanifest','robots.txt','sitemap.xml','ads.txt','zynclick-mark.png'].includes(entry.name))) {
    const inputPath = path.join(source, entry.name);
    const outputPath = path.join(output, entry.name);
    if (entry.name.endsWith('.html')) {
      const html = await readFile(inputPath, 'utf8');
      await writeFile(outputPath, prepareHtml(preparePolicyHtml(html, homeHtml), api));
    } else {
      await cp(inputPath, outputPath);
    }
  } else if (entry.isDirectory() && ['assets','workflows'].includes(entry.name)) {
    await cp(path.join(source, entry.name), path.join(output, entry.name), { recursive: true });
  }
}
await writeFile(path.join(output, 'policy-home.css'), policyHomeCss(homeCss));
const config = { API_BASE_URL: api, PUBLIC_API_URL: api, API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', API_BASE_FALLBACKS: process.env.API_FALLBACK_URLS || '', PUBLIC_API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL || '' };
for (const key of ['API_KEY','AUTH_DOMAIN','PROJECT_ID','STORAGE_BUCKET','MESSAGING_SENDER_ID','APP_ID','MEASUREMENT_ID']) config['PUBLIC_FIREBASE_' + key] = process.env['PUBLIC_FIREBASE_' + key] || '';
await writeFile(path.join(output, 'app-config.js'), 'window.ZYNCLICK_CONFIG=Object.assign({},window.ZYNCLICK_CONFIG||{},' + JSON.stringify(config) + ');\n');
const headers = await readFile(path.join(root, 'deploy/cloudflare/_headers'), 'utf8');
await writeFile(path.join(output, '_headers'), headers.replace(/^(\s*Content-Security-Policy:.*)$/gim, line => allowApiInCsp(line, api)));
console.log('Cloudflare Pages output:', output);
