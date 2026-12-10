import { runWorkspaceHelper } from './workspace-helper.js';
import { fileURLToPath } from 'node:url';
import { validateBody } from './workspace.js';
export const renderer = fileURLToPath(
  new URL('../artifacts/native/render-document', import.meta.url),
);
export async function renderDocument(body, signal) {
  validateBody(body);
  const result = await runWorkspaceHelper(renderer, [], {
    input: body,
    signal,
    encoding: 'buffer',
    env: {},
    timeout: 3000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw Error('Document renderer failed. Check the build and input limits.');
  return result.stdout;
}
