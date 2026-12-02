import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { ExecutionQueue } from '../src/execution-queue.js';

test('recent high priorities lead while older waiting jobs eventually precede new arrivals', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agentlane-fair-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const queue = new ExecutionQueue(join(dir, 'exec'), 'fixture', 'fixture', true);
  const workspace = new Workspace(join(dir, 'docs'), [{ name: 'doc', body: '0' }]);
  const staged = new WorkspaceJobs(workspace);
  try {
    const low = randomUUID(),
      high = randomUUID(),
      fresh = randomUUID();
    queue.submit(low, 'low', -5);
    queue.submit(high, 'high', 5);
    assert.equal(queue.claim().id, high);
    queue.db.prepare('UPDATE job SET created=created-310000 WHERE id=?').run(low);
    queue.submit(fresh, 'fresh', 5);
    assert.equal(queue.claim().id, low);
    staged.submit('low', [{ name: 'doc', version: 2, body: 'aged' }], -5);
    staged.submit('high', [{ name: 'doc', version: 1, body: 'recent' }], 5);
    staged.tick();
    assert.equal(workspace.read('doc').body, 'recent');
    staged.submit('fresh', [{ name: 'doc', version: 3, body: 'last' }], 5);
    staged.db.prepare('UPDATE job SET updated=updated-310000 WHERE id=?').run('low');
    staged.tick();
    assert.equal(workspace.read('doc').body, 'aged');
  } finally {
    workspace.close();
    queue.close();
  }
});
