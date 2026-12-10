import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlRegistry } from '../src/control-registry.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireResponsive = process.argv.includes('--require-responsive');
const root = mkdtempSync(join(tmpdir(), 'al-vscode-resource-lock-'));
const directories = Object.fromEntries(
  ['workspace', 'queue', 'control'].map((name) => [name, join(root, name)]),
);
const workspace = new Workspace(directories.workspace, [{ name: 'note', body: 'original' }]);
const jobs = new WorkspaceJobs(workspace);
const queue = new ExecutionQueue(directories.queue, 'fixture', 'fixture', true);
const registry = new ControlRegistry(directories.control, true);
const queueId = '12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
let host, locked, extraLock;

async function measure(act) {
  const start = performance.now();
  const timer = delay(0).then(() => performance.now() - start);
  const result = await Promise.resolve()
    .then(act)
    .catch((error) => ({ error }));
  const timerMs = await timer;
  if (requireResponsive) assert(timerMs < 500);
  else assert(timerMs > 750);
  return { result, timerMs };
}

function lock(db, mode) {
  db.exec(mode === 'writer' ? 'BEGIN IMMEDIATE' : 'BEGIN EXCLUSIVE');
  locked = db;
}

function unlock() {
  locked.exec('ROLLBACK');
  locked = undefined;
}

function blocked() {
  assert.match(host.errors.at(-1), requireResponsive ? /resource is busy/i : /database is locked/i);
}

try {
  jobs.submit('review', [{ name: 'note', version: 1, body: 'reviewed edit', review: true }]);
  assert(jobs.tick());
  queue.submit(queueId, 'printf fixture');
  const owner = registry.start(['workspace']);
  registry.requestHandoff(owner, 'workspace', 'assist', 'manual_review');
  host = await openControlFixture(root, source, { staged: true });
  await host.select('select', directories.workspace);
  await host.select('selectQueue', directories.queue);
  await host.select('registry', directories.control);
  await host.showDashboard();
  assert.deepEqual(host.errors, []);
  const rows = host.tree.getChildren();
  const reviewItem = rows.find(({ jobId }) => jobId === 'review');
  const queueItem = rows.find(({ jobId }) => jobId === queueId);
  assert(reviewItem && queueItem);
  const readings = [];

  for (const [resource, db, notice, independent] of [
    ['workspace', workspace.db, 'Staged workspace busy', /12345678/],
    ['queue', queue.db, 'Background queue busy', /note/],
  ]) {
    lock(db, 'exclusive');
    const dashboard = await measure(() => host.execute('refresh'));
    const model = host.models.at(-1);
    const tree = await measure(() => host.tree.getChildren());
    const showsIndependent = model.sections.some(({ rows }) =>
      rows.some(({ label }) => independent.test(label)),
    );
    const showsAssistance = model.sections.some(
      ({ name, rows }) => name === 'Human assistance' && rows.length === 1,
    );
    if (requireResponsive) {
      assert(model.status.includes(notice));
      if (resource === 'workspace') assert(!model.status.includes('agent owns staged workspace'));
      assert(tree.result.some(({ label }) => label === notice));
      assert(tree.result.some(({ label }) => independent.test(label)));
      assert(showsIndependent && showsAssistance);
    } else {
      assert.equal(model.status, 'Runtime data unavailable');
      assert.match(tree.result.error.message, /database is locked/i);
      assert(!showsIndependent && !showsAssistance);
    }
    readings.push({
      resource,
      dashboardTimerMs: dashboard.timerMs,
      treeTimerMs: tree.timerMs,
      showsIndependent,
      showsAssistance,
    });
    unlock();
    await host.execute('refresh');
  }

  let overlapTimerMs;
  if (requireResponsive) {
    lock(workspace.db, 'exclusive');
    queue.db.exec('BEGIN EXCLUSIVE');
    extraLock = queue.db;
    const overlap = await measure(() => host.execute('refresh'));
    const model = host.models.at(-1);
    assert.match(model.status, /Staged workspace busy/);
    assert.match(model.status, /Background queue busy/);
    assert(
      model.sections.some(({ name, rows }) => name === 'Human assistance' && rows.length === 1),
    );
    extraLock.exec('ROLLBACK');
    extraLock = undefined;
    unlock();
    overlapTimerMs = overlap.timerMs;
    await host.execute('refresh');
  }

  lock(workspace.db, 'writer');
  const takeover = await measure(() => host.execute('ownership'));
  blocked();
  assert.equal(workspace.isHeld(), false);
  unlock();

  host.setPicker((choices) => {
    if (choices.includes('Approve this staged edit')) lock(workspace.db, 'writer');
    return choices[0];
  });
  const approval = await measure(() => host.execute('control', reviewItem));
  blocked();
  assert.equal(jobs.get('review').state, 'waiting_for_approval');
  assert.equal(workspace.read('note').version, 1);
  unlock();

  lock(queue.db, 'writer');
  host.setPicker(() => 'cancel');
  const cancellation = await measure(() => host.execute('shellJob', queueItem));
  blocked();
  assert.equal(queue.status(queueId).state, 'queued');
  unlock();
  await host.execute('shellJob', queueItem);
  assert.equal(queue.status(queueId).state, 'cancelled');
  host.setPicker((choices) => choices[0]);
  await host.execute('ownership');
  assert(workspace.isHeld());
  await host.execute('ownership');
  assert.equal(workspace.isHeld(), false);
  await host.execute('control', reviewItem);
  assert.equal(jobs.get('review').state, 'queued');
  assert(jobs.tick());
  assert.deepEqual({ ...workspace.read('note') }, { body: 'reviewed edit', version: 2 });
  console.log(
    JSON.stringify({
      readings,
      overlapTimerMs,
      takeoverTimerMs: takeover.timerMs,
      approvalTimerMs: approval.timerMs,
      cancellationTimerMs: cancellation.timerMs,
      decisionsAfterUnlockVerified: true,
    }),
  );
} finally {
  if (extraLock) extraLock.exec('ROLLBACK');
  if (locked) unlock();
  host?.close();
  workspace.close();
  queue.close();
  registry.close();
  rmSync(root, { recursive: true, force: true });
}
