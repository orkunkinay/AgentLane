import { cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const dest = resolve('artifacts/vscode/agentlane-local.agentlane-control-0.1.0');
await mkdir(dest, { recursive: true });
await cp('integrations/vscode', dest, { recursive: true });
await mkdir(join(dest, 'runtime'), { recursive: true });
await writeFile(join(dest, 'runtime/package.json'), JSON.stringify({ type: 'module' }));
for (const name of [
  'workspace.js',
  'workspace-merge.js',
  'workspace-jobs.js',
  'control-registry.js',
  'attention-control.js',
  'shell-queue.js',
  'execution-queue.js',
  'paths.js',
])
  await copyFile(join('src', name), join(dest, 'runtime', name));
console.log(dest);
