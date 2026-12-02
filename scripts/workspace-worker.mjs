import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { setTimeout as delay } from 'node:timers/promises';
import { freemem, setPriority, constants } from 'node:os';
import { AttentionFirewall } from '../src/attention-firewall.js';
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
  while (!stopping) {
    let worked = false;
    if (freemem() > 128 * 1024 * 1024)
      for (const queue of queues) {
        if (firewall.inspect('job_step') === 'allowed') worked = queue.tick() || worked;
      }
    await delay(worked ? 25 : 500);
  }
} finally {
  for (const workspace of workspaces) workspace.close();
}
