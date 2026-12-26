import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Workspace, sqliteBusy } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { attentionControl } from '../src/attention-control.js';

test('workspace creation provisions empty queues and older workspaces can add missing tables', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-queue-schema-'));
  const dir = join(root, 'workspace');
  const workspace = new Workspace(dir, [{ name: 'note', body: 'original' }]);
  t.after(() => {
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const table of ['job', 'reviewed_step', 'worker_sample'])
    assert(
      workspace.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table),
    );
  workspace.db.exec('DROP TABLE job; DROP TABLE reviewed_step; DROP TABLE worker_sample');
  const jobs = new WorkspaceJobs(workspace);
  assert.deepEqual(jobs.list(), []);
  assert.equal(
    jobs.submit('first', [{ name: 'note', version: 1, body: 'updated' }]).state,
    'queued',
  );
  assert.equal(new WorkspaceJobs(workspace).get('first').progress, 0);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'original', version: 1 });
});

test('worker checkpoints survive termination, duplicate submission and human takeover', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-queue-')),
    dir = join(root, 'workspace'),
    file = join(root, 'note');
  writeFileSync(file, '0');
  const ws = new Workspace(dir, [file]),
    jobs = new WorkspaceJobs(ws);
  let worker, exited;
  async function stop() {
    if (worker) {
      worker.kill('SIGKILL');
      await exited;
      worker = null;
    }
  }
  t.after(async () => {
    await stop();
    ws.close();
    rmSync(root, { recursive: true, force: true });
  });
  function start() {
    worker = spawn(
      process.execPath,
      [
        '--import',
        fileURLToPath(new URL('./fixtures/workspace-resources.mjs', import.meta.url)),
        'scripts/workspace-worker.mjs',
        dir,
      ],
      {
        stdio: 'ignore',
        env: {
          ...process.env,
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'samples'),
          AGENTLANE_WORKSPACE_FIXTURE_PRESSURE: 'normal',
        },
      },
    );
    exited = once(worker, 'exit');
  }
  async function until(predicate) {
    for (let i = 0; i < 500; i++) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail('Worker deadline elapsed ' + JSON.stringify(jobs.workerStatus()));
  }
  const steps = Array.from({ length: 16 }, (_, i) => ({
    name: 'note',
    version: i + 1,
    body: String(i + 1),
  }));
  jobs.submit('first', steps);
  start();
  await until(() => jobs.get('first').progress >= 1);
  ws.hold(true);
  await stop();
  const checkpoint = jobs.get('first').progress;
  assert.ok(checkpoint > 0 && checkpoint < 16);
  assert.throws(() => ws.edit('note', checkpoint + 1, 'override'), /taken over/);
  assert.equal(jobs.submit('first', steps).progress, checkpoint);
  assert.throws(() => jobs.submit('first', steps.slice(1)), /different instructions/);
  start();
  await delay(100);
  assert.equal(jobs.get('first').progress, checkpoint);
  ws.hold(false);
  await until(() => jobs.get('first').state === 'completed');
  assert.equal(ws.read('note').version, 17);
  assert.equal(ws.read('note').body, '16');
  await stop();
  jobs.submit('conflict', steps);
  jobs.control('conflict', 'pause');
  assert.equal(jobs.tick(), false);
  jobs.control('conflict', 'resume');
  assert.equal(jobs.tick(), true);
  assert.equal(jobs.get('conflict').state, 'failed');
  jobs.submit('cancel', steps);
  jobs.control('cancel', 'priority', 4);
  jobs.control('cancel', 'cancel');
  assert.equal(jobs.tick(), false);
});

test('killing a worker between its document update and checkpoint rolls both back', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-crash-')),
    dir = join(root, 'stage');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ws = new Workspace(dir, [{ name: 'note', body: 'before' }]);
  t.after(() => ws.close());
  const jobs = new WorkspaceJobs(ws);
  jobs.submit('update', [{ name: 'note', version: 1, body: 'after' }]);
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {Workspace} from './src/workspace.js';
   import {WorkspaceJobs} from './src/workspace-jobs.js';
   const workspace=new Workspace(process.argv[1]);
   const jobs=new WorkspaceJobs(workspace);
   workspace.db.function('terminate_worker',()=>process.kill(process.pid,'SIGKILL'));
   workspace.db.exec('CREATE TEMP TRIGGER interrupt_step AFTER UPDATE ON document BEGIN SELECT terminate_worker(); END');
   jobs.tick();
 `,
      dir,
    ],
    { stdio: 'ignore' },
  );
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  assert.deepEqual({ ...ws.read('note') }, { body: 'before', version: 1 });
  assert.equal(jobs.get('update').progress, 0);
  jobs.tick();
  assert.equal(jobs.get('update').state, 'completed');
  assert.equal(ws.read('note').version, 2);
  assert.equal(jobs.tick(), false);
});

test('a busy worker commit leaves both the revision and checkpoint ready for a later turn', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-busy-worker-'));
  const directory = join(root, 'stage');
  const reader = new Workspace(directory, [{ name: 'note', body: 'original' }]);
  const worker = new Workspace(directory, [], { waitForLocks: false });
  const jobs = new WorkspaceJobs(worker);
  t.after(() => {
    worker.close();
    reader.close();
    rmSync(root, { recursive: true, force: true });
  });
  jobs.submit('update', [{ name: 'note', version: 1, body: 'updated' }]);
  reader.db.exec('BEGIN');
  try {
    assert.equal(reader.read('note').version, 1);
    assert.throws(() => jobs.tick(), sqliteBusy);
    assert.equal(jobs.get('update').progress, 0);
    assert.equal(worker.read('note').version, 1);
  } finally {
    reader.db.exec('ROLLBACK');
  }
  assert.equal(jobs.tick(), true);
  assert.equal(jobs.get('update').progress, 1);
  assert.equal(worker.read('note').version, 2);
});

for (const rapid of [false, true])
  test(`${rapid ? 'A completed pause and resume' : 'An active pause'} after workspace admission preserves the staged revision`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-pause-'));
    const dir = join(root, 'workspace');
    const workspace = new Workspace(dir, [{ name: 'note', body: 'before' }]);
    const jobs = new WorkspaceJobs(workspace);
    jobs.submit('edit', [{ name: 'note', version: 1, body: 'after' }]);
    const gate = join(root, 'writer-held');
    const dispatch = join(root, 'dispatch');
    const preload = join(root, 'preload.mjs');
    writeFileSync(
      preload,
      `
      import { existsSync } from 'node:fs';
      import { WorkspaceJobs } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/workspace-jobs.js')).href)};
      const gate = ${JSON.stringify(gate)};
      const tick = WorkspaceJobs.prototype.tick;
      let first = true;
      WorkspaceJobs.prototype.tick = function (...args) {
        if (first) {
          first = false;
          process.send('admitted');
          const sleep = new Int32Array(new SharedArrayBuffer(4));
          const deadline = performance.now() + 4000;
          while (!existsSync(gate)) {
            if (performance.now() >= deadline) throw Error('Writer did not acquire the lock');
            Atomics.wait(sleep, 0, 0, 5);
          }
          process.send('claiming');
          while (!existsSync(${JSON.stringify(dispatch)})) {
            if (performance.now() >= deadline) throw Error('The dispatch gate did not release');
            Atomics.wait(sleep, 0, 0, 5);
          }
        }
        const changed = tick.apply(this, args);
        process.send({ changed });
        return changed;
      };
    `,
    );
    const worker = spawn(
      process.execPath,
      ['--import', preload, 'scripts/workspace-worker.mjs', dir],
      {
        env: { ...process.env, AGENTLANE_STATE_DIR: root },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      },
    );
    const exit = once(worker, 'exit');
    t.after(async () => {
      worker.kill('SIGTERM');
      await exit;
      workspace.close();
      rmSync(root, { recursive: true, force: true });
    });
    const next = async () =>
      (await once(worker, 'message', { signal: AbortSignal.timeout(7000) }))[0];
    assert.equal(await next(), 'admitted');
    let interruptedAt;
    workspace.db.exec('BEGIN IMMEDIATE');
    try {
      const claiming = next();
      writeFileSync(gate, '');
      assert.equal(await claiming, 'claiming');
      attentionControl('pause', root);
      if (rapid) attentionControl('resume', root);
      interruptedAt = performance.now();
    } finally {
      workspace.db.exec('COMMIT');
    }
    const fenced = next();
    writeFileSync(dispatch, '');
    assert.deepEqual(await fenced, { changed: false });
    const fencedMs = performance.now() - interruptedAt;
    assert.deepEqual({ ...workspace.read('note') }, { body: 'before', version: 1 });
    assert.equal(jobs.get('edit').progress, 0);
    const resumed = next();
    if (!rapid) attentionControl('resume', root);
    assert.deepEqual(await resumed, { changed: true });
    if (rapid)
      t.diagnostic(JSON.stringify({ fencedMs, committedMs: performance.now() - interruptedAt }));
    assert.deepEqual({ ...workspace.read('note') }, { body: 'after', version: 2 });
    assert.equal(jobs.get('edit').state, 'completed');
  });

test('human review binds to a single job step and document version', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ws = new Workspace(join(root, 'stage'), [{ name: 'note', body: 'old' }]);
  t.after(() => ws.close());
  const jobs = new WorkspaceJobs(ws);
  const step = { name: 'note', version: 1, body: 'new', review: true };
  ws.setReview(true);
  assert.throws(() => ws.edit('note', 1, 'direct'), /Human review required/);
  jobs.submit('one', [{ ...step, review: false }]);
  jobs.submit('two', [step]);
  jobs.tick();
  jobs.tick();
  assert.equal(jobs.get('one').state, 'waiting_for_approval');
  assert.equal(ws.read('note').version, 1);
  assert.equal(jobs.tick(), false);
  const one = jobs.review('one'),
    two = jobs.review('two');
  assert.throws(() => jobs.decide('one', two.receipt, true), /stale/);
  jobs.decide('one', one.receipt, true);
  jobs.tick();
  assert.equal(ws.read('note').version, 2);
  assert.equal(jobs.get('one').state, 'completed');
  assert.throws(() => jobs.decide('two', two.receipt, true), /stale/);
  jobs.decide('two', jobs.review('two').receipt, false);
  assert.equal(jobs.get('two').state, 'cancelled');
});

test('worker memory refusal preserves the queued edit and reports pressure', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-worker-pressure-'));
  const dir = join(root, 'workspace');
  const ws = new Workspace(dir, [{ name: 'note', body: 'before' }]);
  const jobs = new WorkspaceJobs(ws);
  jobs.submit('pressure', [{ name: 'note', version: 1, body: 'after' }]);
  const child = spawn(
    process.execPath,
    [
      '--import',
      fileURLToPath(new URL('./fixtures/workspace-resources.mjs', import.meta.url)),
      'scripts/workspace-worker.mjs',
      dir,
    ],
    {
      stdio: 'ignore',
      env: {
        ...process.env,
        AGENTLANE_STATE_DIR: root,
        AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'samples'),
        AGENTLANE_WORKSPACE_FIXTURE_PRESSURE: 'high',
      },
    },
  );
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
    ws.close();
    rmSync(root, { recursive: true, force: true });
  });
  const deadline = performance.now() + 5000;
  while (jobs.workerStatus().state === 'unobserved' && performance.now() < deadline)
    await delay(10);
  assert.equal(jobs.workerStatus().admission, 'memory pressure');
  assert.equal(jobs.get('pressure').progress, 0);
  assert.deepEqual({ ...ws.read('note') }, { body: 'before', version: 1 });
});
