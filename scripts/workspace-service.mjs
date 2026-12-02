// Print a launchd job for explicit installation by the operator.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { stateDir } from '../src/paths.js';
import { workerService } from '../src/worker-service.js';
import { Workspace } from '../src/workspace.js';
const directories = process.argv.slice(2).map((dir) => resolve(dir));
if (!directories.length || directories.length > 16)
  throw Error('Supply 1 to 16 initialized workspaces.');
for (const dir of directories) new Workspace(dir).close();
const args = [
  process.execPath,
  fileURLToPath(new URL('./workspace-worker.mjs', import.meta.url)),
  ...directories,
];
console.log(workerService('org.agentlane.workspace-worker', args, stateDir));
