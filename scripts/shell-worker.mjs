import { ShellQueue } from '../src/shell-queue.js';
import { openShell, openEngine } from '../src/isolated-shell.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { setTimeout as delay } from 'node:timers/promises';
import { setPriority, constants } from 'node:os';
const [mode, directory, socket, image, ...extra] = process.argv.slice(2);
if (!['init', 'run'].includes(mode) || !directory || !socket || !image || extra.length)
  throw Error('Supply init|run, private queue directory, socket and image ID.');
await openEngine(socket, image);
const queue = new ShellQueue(directory, socket, image, mode === 'init');
if (mode === 'run') {
  const execute = await openShell(socket, image);
  const firewall = new AttentionFirewall('terminal');
  const lock = queue.workerLease();
  let stopping = false,
    active;
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      stopping = true;
      active?.abort();
    });
  try {
    setPriority(0, constants.priority.PRIORITY_LOW);
    queue.recover();
    while (!stopping) {
      if (firewall.inspect('shell_run') !== 'allowed') {
        await delay(500);
        continue;
      }
      const job = queue.claim();
      if (!job) {
        await delay(350);
        continue;
      }
      active = new AbortController();
      const timer = setInterval(() => {
        try {
          if (queue.status(job.id).state === 'cancelling') active.abort();
        } catch {
          active.abort();
        }
      }, 150);
      try {
        const result = await execute(job.script, active.signal);
        queue.finish(job, result, result.exit === 0 ? 'completed' : 'failed');
      } catch {
        queue.finish(job, null, 'outcome_unknown');
      } finally {
        clearInterval(timer);
        active = null;
      }
    }
  } finally {
    lock.close();
    queue.close();
  }
} else queue.close();
