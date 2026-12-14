// Render a per-queue LaunchAgent. Only the operator installs or registers it.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { ExecutionQueue } from '../src/execution-queue.js';
import { workerService } from '../src/worker-service.js';
import { stateDir } from '../src/paths.js';
const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length)
  throw Error('Supply one initialized private browser or terminal queue directory.');
const directory = realpathSync(path);
const queue = ExecutionQueue.openForOperator(directory);
try {
  const { socket, image } = queue.db.prepare('SELECT socket,image FROM grant_record').get();
  const browser = queue.kind === 'browser';
  const managed = queue.kind === 'managed';
  if (!browser && !managed && queue.kind !== 'terminal') throw Error('Unknown worker kind.');
  const script = managed ? 'managed.mjs' : browser ? 'browser-worker.mjs' : 'shell-worker.mjs';
  const args = [
    process.execPath,
    fileURLToPath(new URL(script, import.meta.url)),
    'run',
    directory,
  ];
  if (!browser && !managed) args.push(socket, image);
  const key = createHash('sha256').update(directory).digest('hex').slice(0, 24);
  console.log(
    workerService('org.agentlane.' + queue.kind + '-' + key, args, browser ? socket : stateDir),
  );
} finally {
  queue.close();
}
