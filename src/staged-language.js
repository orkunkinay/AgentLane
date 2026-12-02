import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const compiler =
  '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript/lib/typescript.js';
const worker = fileURLToPath(new URL('./staged-language-worker.js', import.meta.url));
export function queryLanguage(workspace, query) {
  const files = workspace.db
    .prepare('SELECT name, version, body FROM document ORDER BY name')
    .all()
    .filter((row) => /\.[cm]?[jt]sx?$/.test(row.name));
  if (!files.some((file) => file.name === query.name))
    throw Error('Select a staged JavaScript or TypeScript document.');
  const result = spawnSync(process.execPath, ['--max-old-space-size=160', worker], {
    input: JSON.stringify({ files, query }),
    encoding: 'utf8',
    timeout: 5000,
    killSignal: 'SIGKILL',
    maxBuffer: 262144,
    env: {},
  });
  if (result.error || result.status !== 0)
    throw Error('Language query failed or exceeded its resource budget.');
  return JSON.parse(result.stdout);
}
