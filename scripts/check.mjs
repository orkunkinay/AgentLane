import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
let checked = 0;
async function checkDirectory(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !['node_modules', 'artifacts'].includes(entry.name))
      await checkDirectory(join(dir, entry.name));
    if (!entry.isFile()) continue;
    const file = entry.name;
    if (!/\.(mjs|js)$/.test(file)) continue;
    const path = join(entry.parentPath, file);
    const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
    if (result.status !== 0) {
      process.stderr.write(result.stderr);
      process.exit(1);
    }
    checked++;
  }
}
for (const dir of ['src', 'extension', 'scripts', 'experiments', 'test', 'examples', 'deploy'])
  await checkDirectory(dir);
for (const path of [
  'package.json',
  'package-lock.json',
  'extension/manifest.json',
  '.prettierrc.json',
]) {
  JSON.parse(await readFile(path, 'utf8'));
}
console.log(`Syntax checked ${checked} JavaScript files and 4 JSON files.`);
