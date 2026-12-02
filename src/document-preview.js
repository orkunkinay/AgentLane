import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateBody } from './workspace.js';
export const renderer = fileURLToPath(
  new URL('../artifacts/native/render-document', import.meta.url),
);
export function renderDocument(body) {
  validateBody(body);
  const result = spawnSync(renderer, [], {
    input: body,
    env: {},
    timeout: 3000,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error)
    throw Error('Document renderer failed. Check the build and input limits.');
  return result.stdout;
}
