import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';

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
    worker = spawn(process.execPath, ['scripts/workspace-worker.mjs', dir], { stdio: 'ignore' });
    exited = once(worker, 'exit');
  }
  async function until(predicate) {
    for (let i = 0; i < 500; i++) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail('Worker deadline elapsed');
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
