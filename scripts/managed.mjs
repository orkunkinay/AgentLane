import { readFileSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';
import { configDigest, configSchema, execution, submittedTask } from '../src/managed-config.js';
import { managedBackend } from '../src/managed-backend.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { supervise } from '../src/job-supervisor.js';
import { publishReceipt, readReceipt } from '../src/attempt-receipt.js';

const [command, path, argument, value] = process.argv.slice(2);
const print = (data) => console.log(JSON.stringify(data, null, 2));
const jsonFile = (file, max) => {
  if (typeof file !== 'string' || !statSync(file).isFile() || statSync(file).size > max)
    throw Error('Expected a JSON file within the input size budget.');
  return JSON.parse(readFileSync(file, 'utf8'));
};
if (
  !path ||
  ![
    'init',
    'submit',
    'run',
    'list',
    'status',
    'priority',
    'pause',
    'resume',
    'cancel',
    'pause-admission',
    'resume-admission',
    'summary',
  ].includes(command)
)
  throw Error(
    'Usage: node scripts/managed.mjs <init|submit|run|list|status|priority|pause|resume|cancel|pause-admission|resume-admission|summary> QUEUE [FILE|JOB|CURSOR] [VALUE]',
  );

const directory = command === 'init' ? resolve(path) : realpathSync(path);
const config = configSchema.parse(
  command === 'init' ? jsonFile(argument, 256 * 1024) : readReceipt(directory, 'managed-profile'),
);
const queue = new ExecutionQueue(
  directory,
  hostname(),
  configDigest(config),
  command === 'init',
  'managed',
);
try {
  if (command === 'init') {
    publishReceipt(directory, 'managed-profile', config, true);
    print({ directory });
  } else if (command === 'submit') {
    const tasks = jsonFile(argument, 32 * 1024 ** 2);
    if (!Array.isArray(tasks) || tasks.length > 10000)
      throw Error('Supply a JSON array of up to 10,000 tasks.');
    print(
      queue.submitBatch(
        tasks.map((item) => {
          const { id, priority, ...task } = submittedTask.parse(item);
          const resolved = execution(task, config);
          return { id, priority, script: JSON.stringify(task), resources: resolved.resources };
        }),
      ),
    );
  } else if (command === 'run') {
    const backend = await managedBackend(queue, config);
    const firewall = new AttentionFirewall('terminal');
    await supervise(queue, firewall, null, null, {
      backend,
      config,
      execute: (job) => execution(JSON.parse(job.script), config),
    });
  } else if (command === 'list') {
    const before = argument === undefined ? Number.MAX_SAFE_INTEGER : Number(argument);
    if (!Number.isSafeInteger(before) || before <= 0) throw Error('Invalid list cursor.');
    print(queue.list(before));
  } else if (command === 'summary') print({ counts: queue.counts(), admission: queue.admission() });
  else if (command === 'status') print(queue.status(argument));
  else if (command === 'pause-admission' || command === 'resume-admission') {
    queue.pauseAdmissions(command === 'pause-admission');
    print(queue.admission());
  } else print(queue.control(argument, command, Number(value)));
} finally {
  queue.close();
}
