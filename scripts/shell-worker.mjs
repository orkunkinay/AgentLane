import { ShellQueue } from '../src/shell-queue.js';
import { openShell, openEngine } from '../src/isolated-shell.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { supervise } from '../src/job-supervisor.js';
const [mode, directory, socket, image, ...extra] = process.argv.slice(2);
if (!['init', 'run'].includes(mode) || !directory || !socket || !image || extra.length)
  throw Error('Supply init|run, private queue directory, socket and image ID.');
await openEngine(socket, image);
const queue = new ShellQueue(directory, socket, image, mode === 'init');
if (mode === 'run') {
  const execute = await openShell(socket, image);
  const firewall = new AttentionFirewall('terminal');
  await supervise(queue, firewall, 'shell_run', async (job, signal) => {
    const result = await execute(job.script, signal);
    return { result, state: result.exit === 0 ? 'completed' : 'failed' };
  });
} else queue.close();
