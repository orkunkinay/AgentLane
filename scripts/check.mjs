import { readdir, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
const paths = ['assets/app.js'];
async function collect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['node_modules', 'artifacts'].includes(entry.name))
      await collect(path);
    if (entry.isFile() && /\.(?:mjs|cjs|js)$/.test(entry.name)) paths.push(path);
  }
}
for (const dir of ['src', 'extension', 'scripts', 'experiments', 'test', 'examples', 'deploy'])
  await collect(dir);
paths.sort();
let cursor = 0;
const failures = [];
async function worker() {
  while (cursor < paths.length) {
    const path = paths[cursor++];
    await new Promise((resolve) => {
      const child = spawn(process.execPath, ['--check', path], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        failures.push({ path, message: error.message });
        resolve();
      });
      child.on('close', (code) => {
        if (code !== 0) failures.push({ path, message: stderr || 'Syntax checker failed' });
        resolve();
      });
    });
  }
}
// Bound parallel child processes so startup waits overlap without an unbounded launch burst.
await Promise.all(Array.from({ length: 4 }, worker));
if (failures.length) {
  for (const failure of failures.sort((a, b) => a.path.localeCompare(b.path)))
    process.stderr.write(failure.path + '\n' + failure.message + '\n');
  process.exitCode = 1;
} else {
  for (const path of [
    'package.json',
    'package-lock.json',
    'extension/manifest.json',
    '.prettierrc.json',
  ])
    JSON.parse(await readFile(path, 'utf8'));
  console.log(`Syntax checked ${paths.length} JavaScript files and 4 JSON files.`);
}
