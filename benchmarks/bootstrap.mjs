// Built-ins only until the repository's own locked dependencies are ready.
import { access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '..');
try {
  await access(join(root, 'node_modules/playwright/package.json'));
  await access(join(root, 'node_modules/@modelcontextprotocol/sdk/package.json'));
} catch {
  if (process.argv.includes('--offline'))
    throw Error('Offline root dependencies missing; prepare once online');
  console.log('Preparing repository package-lock dependencies…');
  await promisify(execFile)('npm', ['ci', '--no-audit', '--no-fund'], {
    cwd: root,
    timeout: 300000,
    maxBuffer: 1024 * 1024,
  });
}
await import('./run.mjs');
