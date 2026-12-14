import { setTimeout as delay } from 'node:timers/promises';
import { setPriority, constants } from 'node:os';
import { superviseManaged } from './managed-supervision.js';
export async function supervise(queue, firewall, operation, execute, managed) {
  const lock = queue.workerLease();
  let stopping = false,
    active;
  const signals = ['SIGINT', 'SIGTERM'];
  const stop = () => {
    stopping = true;
    active?.abort();
  };
  for (const signal of signals) process.once(signal, stop);
  try {
    setPriority(0, constants.priority.PRIORITY_LOW);
    if (managed) return await superviseManaged(queue, firewall, managed, () => stopping);
    queue.recover();
    while (!stopping) {
      // Empty and suspended queues need discovery polling, but consume no dispatch budget.
      if (!queue.hasWork()) {
        await delay(350);
        continue;
      }
      const generation = firewall.pauseGeneration();
      if (generation === undefined || firewall.inspect(operation) !== 'allowed') {
        await delay(500);
        continue;
      }
      const job = queue.claim();
      if (!job) {
        await delay(350);
        continue;
      }
      // SQLite may block the claim behind another queue writer after admission.
      if (firewall.admissionFence(generation)) {
        queue.returnUnstarted(job);
        await delay(500);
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
        const { result, state } = await execute(job, active.signal, generation);
        if (state === 'unstarted') {
          // The adapter confirmed that execution never began and cleanup succeeded.
          queue.returnUnstarted(job);
          await delay(500);
        } else queue.finish(job, result, state);
      } catch {
        queue.finish(job, null, 'outcome_unknown');
      } finally {
        clearInterval(timer);
        active = null;
      }
    }
  } finally {
    for (const signal of signals) process.off(signal, stop);
    lock.close();
    if (!managed) queue.close();
  }
}
