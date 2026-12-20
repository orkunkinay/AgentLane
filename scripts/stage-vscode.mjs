import { cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const dest = resolve(process.argv[2] ?? 'artifacts/vscode/agentlane-local.agentlane-control-0.1.0');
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
  'attention-drafts.js',
  'attention-pause-directory.js',
  'shell-queue.js',
  'execution-queue.js',
  'paths.js',
])
  await copyFile(join('src', name), join(dest, 'runtime', name));
await mkdir(join(dest, 'runtime', 'platform'), { recursive: true });
await copyFile('src/platform/sqlite-files.js', join(dest, 'runtime/platform/sqlite-files.js'));
await mkdir(join(dest, 'extension'), { recursive: true });
await copyFile('extension/errors.js', join(dest, 'extension/errors.js'));
await writeFile(join(dest, 'extension/package.json'), JSON.stringify({ type: 'module' }));
console.log(dest);
