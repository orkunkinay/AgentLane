import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, cpus, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(tmpdir(), 'agentlane-bench-'));
const timings = [],
  workspaces = [];
const sorted = (values) => [...values].sort((a, b) => a - b);
function quantile(values, q) {
  const xs = sorted(values);
  return xs[Math.min(xs.length - 1, Math.floor(q * xs.length))];
}
try {
  const recoveryDir = join(root, 'recovery');
  const recovery = new Workspace(recoveryDir, [{ name: 'value', body: '0' }]);
  workspaces.push(recovery);
  const queue = new WorkspaceJobs(recovery);
  const trials = 100;
  for (let trial = 0; trial < trials; trial++) {
    queue.submit('trial-' + trial, [
      { name: 'value', version: trial + 1, body: String(trial + 1) },
    ]);
    const start = performance.now();
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
     import {Workspace} from './src/workspace.js';
     import {WorkspaceJobs} from './src/workspace-jobs.js';
     const ws=new Workspace(process.argv[1]);const jobs=new WorkspaceJobs(ws);
     ws.db.function('crash',()=>process.kill(process.pid,'SIGKILL'));
     ws.db.exec('CREATE TEMP TRIGGER crash_step AFTER UPDATE ON document BEGIN SELECT crash(); END');jobs.tick();
   `,
        recoveryDir,
      ],
      { stdio: 'ignore', timeout: 3000 },
    );
    assert.equal(child.signal, 'SIGKILL');
    assert.equal(recovery.read('value').version, trial + 1);
    queue.tick();
    assert.equal(recovery.read('value').version, trial + 2);
    timings.push(performance.now() - start);
  }
  const results = [];
  // Counterbalance trial order. Timer delay is a synthetic scheduling probe, not GUI latency.
  for (const [i, active] of [false, true, true, false, false, true, true, false].entries()) {
    const dirs = [join(root, 'a' + i), join(root, 'b' + i)];
    const stages = dirs.map((d) => new Workspace(d, [{ name: 'value', body: '0' }]));
    workspaces.push(...stages);
    const queues = stages.map((w) => new WorkspaceJobs(w));
    for (const q of queues)
      for (let n = 0; n < 32; n++)
        q.submit('job-' + n, [{ name: 'value', version: n + 1, body: String(n + 1) }]);
    const samples = [];
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      samples.push(now - last);
      last = now;
    }, 10);
    const start = performance.now();
    let child, exited, doneMs;
    try {
      if (active) {
        child = spawn(process.execPath, ['scripts/workspace-worker.mjs', ...dirs], {
          env: { ...process.env, AGENTLANE_STATE_DIR: root },
          stdio: 'ignore',
        });
        exited = once(child, 'exit');
      }
      while (performance.now() - start < 2500) {
        await delay(40);
        if (active && !doneMs && queues.every((q) => q.get('job-31').state === 'completed'))
          doneMs = performance.now() - start;
      }
      if (active) assert.ok(doneMs, 'Resource policy deferred or failed the defined workload.');
    } finally {
      clearInterval(timer);
      if (child) {
        child.kill('SIGTERM');
        await exited;
      }
    }
    results.push({
      active,
      samples: samples.length,
      timerP95Ms: quantile(samples, 0.95),
      doneMs,
      workerRss: active ? queues[0].workerStatus().rss : undefined,
    });
  }
  console.log(
    JSON.stringify(
      {
        cpu: cpus()[0].model,
        cores: cpus().length,
        memoryBytes: totalmem(),
        kernel: release(),
        node: process.version,
        recovery: { trials, passed: timings.length, killAndRecoveryP95Ms: quantile(timings, 0.95) },
        twoWorkspaceTrials: results,
      },
      null,
      2,
    ),
  );
} finally {
  for (const w of workspaces) w.close();
  rmSync(root, { recursive: true, force: true });
}
