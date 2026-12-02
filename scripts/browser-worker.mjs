import { resolve } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';
import { supervise } from '../src/job-supervisor.js';
import { BrowserClient } from '../src/client.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { executeWorkflow } from '../src/browser-workflow.js';
import { stateDir } from '../src/paths.js';
const [mode, directory, ...extra] = process.argv.slice(2);
if (!['init', 'run'].includes(mode) || !directory || extra.length)
  throw Error('Supply init|run and a private browser queue directory.');
const client = new BrowserClient({ ephemeral: true });
let environment;
try {
  await client.connect();
  environment = client.environment;
} finally {
  client.close();
}
if (!environment)
  throw Error('Connect the source native bridge and accept the extension disclosure first.');
const queue = new ExecutionQueue(
  directory,
  resolve(stateDir),
  environment,
  mode === 'init',
  'browser',
);
if (mode === 'run')
  await supervise(queue, new AttentionFirewall('browser'), 'screenshot', (job, signal) =>
    executeWorkflow(queue, job, environment, signal),
  );
else queue.close();
