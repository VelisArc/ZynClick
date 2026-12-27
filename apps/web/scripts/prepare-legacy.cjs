const fs = require('node:fs');
const path = require('node:path');
const source = path.resolve(__dirname, '../../../legacy-frontend');
const target = path.resolve(__dirname, '../public/legacy');
if (target !== path.join(path.resolve(__dirname, '..'), 'public', 'legacy')) {
  throw new Error('Unexpected generated directory');
}
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
const allowed = new Set(['.html', '.css', '.js', '.png', '.svg', '.jpg', '.webp', '.ico', '.txt', '.xml', '.webmanifest', '.woff', '.woff2', '.gif']);
function copyDirectory(from, to, root = false) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || (root && entry.name === 'app-config.js')) continue;
    const input = path.join(from, entry.name);
    const output = path.join(to, entry.name);
    if (entry.isDirectory() && ['assets', 'workflows'].includes(entry.name) && root) {
      fs.mkdirSync(output, { recursive: true });
      copyDirectory(input, output);
    } else if (entry.isDirectory() && !root) {
      fs.mkdirSync(output, { recursive: true });
      copyDirectory(input, output);
    } else if (entry.isFile() && allowed.has(path.extname(entry.name).toLowerCase())) {
      fs.copyFileSync(input, output);
    }
  }
}
copyDirectory(source, target, true);
const config = {
  API_BASE_URL: '', PUBLIC_API_URL: '', PUBLIC_SITE_URL: process.env.PUBLIC_SITE_URL || '',
};
for (const key of ['PUBLIC_FIREBASE_API_KEY', 'PUBLIC_FIREBASE_AUTH_DOMAIN', 'PUBLIC_FIREBASE_PROJECT_ID', 'PUBLIC_FIREBASE_STORAGE_BUCKET', 'PUBLIC_FIREBASE_MESSAGING_SENDER_ID', 'PUBLIC_FIREBASE_APP_ID', 'PUBLIC_FIREBASE_MEASUREMENT_ID']) {
  config[key] = process.env[key] || '';
}
fs.writeFileSync(path.join(target, 'app-config.js'), 'window.ZYNCLICK_CONFIG = ' + JSON.stringify(config) + ';\n');
console.log('Original ZynClick UI prepared.');
