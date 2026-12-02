// Kill an actual worker on both sides of its commit. Inspect the persisted job before reconciliation.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, release, cpus } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
const boundaries = ['beforeEdit', 'beforeCommit', 'afterCommit'];
if (process.argv[2] === 'worker') {
  const [, , , dir, boundary] = process.argv;
  const ws = new Workspace(dir);
  const jobs = new WorkspaceJobs(ws);
  ws.db.function('die', () => process.kill(process.pid, 'SIGKILL'));
  const trigger = {
    beforeEdit: 'BEFORE UPDATE ON document',
    beforeCommit: 'AFTER UPDATE OF progress ON job',
  }[boundary];
  if (trigger) ws.db.exec('CREATE TEMP TRIGGER crash ' + trigger + ' BEGIN SELECT die(); END');
  jobs.tick();
  if (boundary === 'afterCommit') process.kill(process.pid, 'SIGKILL');
  process.exit(1);
}
const root = mkdtempSync(join(tmpdir(), 'lane-transaction-'));
try {
  const results = [];
  for (const boundary of boundaries) {
    const directory = join(root, boundary);
    const ws = new Workspace(directory, [{ name: 'doc', body: '0' }]);
    try {
      const jobs = new WorkspaceJobs(ws),
        times = [];
      for (let n = 1; n <= 100; n++) {
        const steps = [{ name: 'doc', version: n, body: String(n) }],
          id = 'job-' + n;
        jobs.submit(id, steps);
        const start = performance.now();
        const child = spawnSync(
          process.execPath,
          [process.argv[1], 'worker', directory, boundary],
          { timeout: 4000, stdio: 'ignore' },
        );
        assert.equal(child.signal, 'SIGKILL');
        assert.equal(jobs.get(id).state, boundary === 'afterCommit' ? 'completed' : 'queued');
        jobs.tick();
        assert.equal(jobs.submit(id, steps).state, 'completed');
        const current = ws.read('doc');
        assert.equal(current.version, n + 1);
        assert.equal(current.body, String(n));
        times.push(performance.now() - start);
      }
      results.push({ boundary, timesMs: times });
    } finally {
      ws.close();
    }
  }
  console.log(
    JSON.stringify(
      { kernel: release(), cpu: cpus()[0].model, node: process.version, results },
      null,
      2,
    ),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
