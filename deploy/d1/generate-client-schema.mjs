import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = new URL('../../apps/api/prisma/schema.prisma', import.meta.url);
const target = new URL('../../apps/api/prisma/schema.d1.prisma', import.meta.url);
let schema = await readFile(source, 'utf8');
schema = schema.replace(/generator client\s*\{[\s\S]*?\}/, `generator client {
  provider = "prisma-client-js"
  output = "../generated/d1"
  engineType = "client"
}`);
schema = schema.replace('provider = "postgresql"', 'provider = "sqlite"')
  .replace('env("DATABASE_URL")', '"file:./d1-placeholder.db"')
  .replace(/(geo_target\s+)String\[\]/, '$1Json')
  .replace(/\s+@db\.(Text|Date)\b/g, '');
await writeFile(target, schema);
console.log('Generated ' + fileURLToPath(target));
