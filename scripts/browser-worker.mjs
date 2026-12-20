import { resolve } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';
import { supervise } from '../src/job-supervisor.js';
import { BrowserClient } from '../src/client.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { executeWorkflow } from '../src/browser-workflow.js';
import { stateDir } from '../src/paths.js';
const [mode, directory, ...extra] = process.argv.slice(2);
if (
  !['init', 'run', 'reconcile'].includes(mode) ||
  !directory ||
  (mode !== 'reconcile' && extra.length)
)
  throw Error('Supply init|run and a private browser queue directory.');
if (mode === 'reconcile') {
  const [id, run, evidenceSha256, resolution] = extra;
  if (extra.length !== 4)
    throw Error('Supply reconcile DIRECTORY JOB RUN EVIDENCE_SHA256 completed|failed|cancelled.');
  const queue = ExecutionQueue.openForOperator(directory);
  try {
    console.log(JSON.stringify(queue.reconcileBrowser(id, run, evidenceSha256, resolution)));
  } finally {
    queue.close();
  }
  process.exit(0);
}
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
  await supervise(
    queue,
    new AttentionFirewall('browser'),
    'screenshot',
    (job, signal, pauseGeneration) =>
      executeWorkflow(queue, job, environment, signal, { pauseGeneration }),
  );
else queue.close();
