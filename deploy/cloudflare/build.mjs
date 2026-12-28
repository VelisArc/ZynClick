import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = path.join(root, 'legacy-frontend');
const output = path.join(root, 'deploy/cloudflare/dist');
const api = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
if (!/^https:\/\/[^/]+(?:\/.*)?$/.test(api)) throw new Error('Set PUBLIC_API_URL to the HTTPS Render backend URL.');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (entry.isFile() && (/\.(html|css)$/.test(entry.name) || ['script.js','app-shell-boot.js','sw.js','site.webmanifest','robots.txt','sitemap.xml','ads.txt','zynclick-mark.png'].includes(entry.name))) {
    await cp(path.join(source, entry.name), path.join(output, entry.name));
  } else if (entry.isDirectory() && ['assets','workflows'].includes(entry.name)) {
    await cp(path.join(source, entry.name), path.join(output, entry.name), { recursive: true });
  }
}
const config = { API_BASE_URL: api, PUBLIC_API_URL: api, API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', API_BASE_FALLBACKS: process.env.API_FALLBACK_URLS || '', PUBLIC_API_FALLBACK_URLS: process.env.API_FALLBACK_URLS || '', PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL || '' };
for (const key of ['API_KEY','AUTH_DOMAIN','PROJECT_ID','STORAGE_BUCKET','MESSAGING_SENDER_ID','APP_ID','MEASUREMENT_ID']) config['PUBLIC_FIREBASE_' + key] = process.env['PUBLIC_FIREBASE_' + key] || '';
await writeFile(path.join(output, 'app-config.js'), 'window.ZYNCLICK_CONFIG=Object.assign({},window.ZYNCLICK_CONFIG||{},' + JSON.stringify(config) + ');\n');
await cp(path.join(root, 'deploy/cloudflare/_headers'), path.join(output, '_headers'));
console.log('Cloudflare Pages output:', output);
