import { runWorkspaceHelper } from './workspace-helper.js';
import { fileURLToPath } from 'node:url';
export const compiler =
  '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/node_modules/typescript/lib/typescript.js';
const worker = fileURLToPath(new URL('./staged-language-worker.js', import.meta.url));
export async function queryLanguage(workspace, query, signal) {
  const files = workspace.db
    .prepare('SELECT name, version, body FROM document ORDER BY name')
    .all()
    .filter((row) => /\.[cm]?[jt]sx?$/.test(row.name));
  if (!files.some((file) => file.name === query.name))
    throw Error('Select a staged JavaScript or TypeScript document.');
  const result = await runWorkspaceHelper(process.execPath, ['--max-old-space-size=160', worker], {
    signal,
    input: JSON.stringify({ files, query }),
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 262144,
    env: {},
  });
  if (result.status !== 0) throw Error('Language query failed or exceeded its resource budget.');
  return JSON.parse(result.stdout);
}
