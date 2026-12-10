import { Workspace, sqliteBusy } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { setTimeout as delay } from 'node:timers/promises';
import { setPriority, constants } from 'node:os';
import { availableMemory, minimumAvailable } from '../src/memory-budget.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { resourcePolicy } from '../src/resource-policy.js';
const firewall = new AttentionFirewall('workspace');
const directories = process.argv.slice(2);
if (!directories.length || directories.length > 16)
  throw Error('Supply 1 to 16 initialized workspace directories.');
setPriority(0, constants.priority.PRIORITY_LOW);
const workspaces = directories.map((dir) => new Workspace(dir));
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
  });
try {
  const queues = workspaces.map((workspace) => new WorkspaceJobs(workspace));
  for (const workspace of workspaces) workspace.stopWaitingForLocks();
  let cursor = 0,
    nextSample = 0;
  while (!stopping) {
    let worked = false;
    const pressure = availableMemory() <= minimumAvailable;
    const sample = performance.now() >= nextSample;
    if (sample) nextSample = performance.now() + 2500;
    for (let i = 0; i < queues.length; i++) {
      const queue = queues[(cursor + i) % queues.length];
      try {
        let decision = pressure ? 'memory pressure' : 'idle';
        let generation;
        if (!pressure && queue.hasWork()) {
          generation = firewall.pauseGeneration();
          decision = generation === undefined ? 'unavailable' : firewall.inspect('job_step');
        }
        if (decision === 'allowed') {
          // Recheck after SQLite grants the writer lock, without charging admission twice.
          worked =
            queue.tick(() => {
              decision = firewall.admissionFence(generation) || 'allowed';
              return decision === 'allowed';
            }) || worked;
        }
        if (sample) queue.sample(decision);
      } catch (error) {
        // A locked workspace, including a locked sample write, must leave peers runnable.
        if (!sqliteBusy(error)) throw error;
      }
    }
    cursor = (cursor + 1) % queues.length;
    await delay(worked ? resourcePolicy().workerDelayMs : 500);
  }
} finally {
  for (const workspace of workspaces) workspace.close();
}
