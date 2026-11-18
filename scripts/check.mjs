import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
let checked = 0;
async function checkDirectory(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      await checkDirectory(path);
      continue;
    }
    if (!entry.isFile() || !/\.(mjs|js)$/.test(entry.name)) continue;
    const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
    if (result.status !== 0) {
      process.stderr.write(result.stderr);
      process.exit(1);
    }
    checked++;
  }
}
for (const dir of ['src', 'extension', 'scripts', 'experiments', 'test', 'benchmarks'])
  await checkDirectory(dir);
for (const path of ['package.json', 'extension/manifest.json', '.prettierrc.json']) {
  JSON.parse(await readFile(path, 'utf8'));
}
console.log(`Syntax checked ${checked} JavaScript files and 3 JSON files.`);
