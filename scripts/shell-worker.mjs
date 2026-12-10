import { ShellQueue } from '../src/shell-queue.js';
import {
  openShell,
  openEngine,
  ShellAdmissionInterruptedError,
  ShellCancelledError,
} from '../src/isolated-shell.js';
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
  await supervise(queue, firewall, 'shell_run', async (job, signal, generation) => {
    try {
      const result = await execute(job.script, signal, undefined, undefined, { generation });
      return { result, state: result.exit === 0 ? 'completed' : 'failed' };
    } catch (error) {
      // The shell only reports cancellation after confirming owned container cleanup.
      if (error instanceof ShellCancelledError) return { state: 'cancelled', result: null };
      if (error instanceof ShellAdmissionInterruptedError) return { state: 'unstarted' };
      throw error;
    }
  });
} else queue.close();
