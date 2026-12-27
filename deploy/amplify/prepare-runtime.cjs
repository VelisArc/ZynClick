const fs = require('node:fs');
const path = require('node:path');
const raw = process.env.API_UPSTREAM_URL;
let url;
try { url = new URL(raw); } catch { throw new Error('Set API_UPSTREAM_URL to the public HTTPS backend base URL in Amplify environment variables.'); }
if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
  throw new Error('API_UPSTREAM_URL must be an HTTPS base URL without credentials, query or fragment.');
}
// Amplify makes build variables available to Next.js at runtime through .env.production.
// Only the non-secret upstream URL is copied into the server bundle.
const file = path.resolve(__dirname, '../../apps/web/.env.production');
fs.writeFileSync(file, 'API_UPSTREAM_URL=' + JSON.stringify(url.toString().replace(/\/$/, '')) + '\n');
console.log('Amplify server runtime configuration prepared.');
