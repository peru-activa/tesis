import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const manifest = JSON.parse(read('src/infrastructure/production-contract-manifest.json'));
const version = JSON.parse(read('package.json')).dependencies.zod;
const installed = JSON.parse(read('package-lock.json')).packages['node_modules/zod'].version;
if (manifest.zod !== version || version !== installed) throw new Error('Production contract Zod version drift');
for (const [file, expected] of Object.entries(manifest.files)) {
  const actual = createHash('sha256').update(read('src/infrastructure/' + file)).digest('hex');
  if (actual !== expected) throw new Error('Production contract drift: ' + file);
}
