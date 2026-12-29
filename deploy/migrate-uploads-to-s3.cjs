// Copy legacy files without deleting or overwriting anything. Dry run by default.
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const repoBuild = path.join(__dirname, '../apps/api/dist/services/upload-storage.service.js');
const storage = require(existsSync(repoBuild) ? repoBuild : '../dist/services/upload-storage.service.js');
const types = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm' };

async function main() {
  if (!process.env.UPLOAD_DIR || !storage.usesObjectStorage())
    throw new Error('Set UPLOAD_DIR and UPLOAD_S3_BUCKET before migration');
  const apply = process.argv.includes('--apply');
  const dir = path.resolve(process.env.UPLOAD_DIR);
  let copied = 0, skipped = 0, eligible = 0, failed = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const type = types[path.extname(entry.name).slice(1).toLowerCase()];
    if (!entry.isFile() || !type || !/^[A-Za-z0-9._-]+$/.test(entry.name)) continue;
    eligible++;
    if (!apply) continue;
    try {
      const file = path.join(dir, entry.name);
      if ((await fs.stat(file)).size > 25 * 1024 * 1024) throw new Error('File exceeds migration limit');
      if (await storage.hasUploadObject(entry.name)) { skipped++; continue; }
      const written = await storage.putUploadObject(entry.name, await fs.readFile(file), type, true);
      if (written) copied++; else skipped++;
    } catch (error) {
      failed++;
      console.error('Copy failed:', entry.name, error.name);
    }
  }
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', eligible, copied, skipped, failed }));
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
