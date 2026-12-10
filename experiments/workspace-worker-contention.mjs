import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireIsolation = process.argv.includes('--require-isolation');
const root = await mkdtemp(join(tmpdir(), 'al-worker-contention-'));
const directory = join(root, 'stage');
const peerDirectory = join(root, 'peer');
const gate = join(root, 'worker-gate');
const reached = join(root, 'interactive-wait');
const runtimeConfig = join(root, 'runtime.json');
const routerPreload = join(root, 'router-preload.mjs');
const adapterPreload = join(root, 'adapter-preload.mjs');
const workerPreload = join(root, 'worker-preload.mjs');
const workspace = new Workspace(directory, [{ name: 'note', body: 'initial' }]);
const peer = new Workspace(peerDirectory, [{ name: 'note', body: 'peer initial' }]);
const jobs = new WorkspaceJobs(workspace);
const peerJobs = new WorkspaceJobs(peer);
const client = new Client({ name: 'workspace-worker-contention', version: '1' });
const steps = [
  { name: 'note', version: 1, body: 'checkpoint' },
  { name: 'note', version: 2, body: 'approved second', review: true },
  { name: 'note', version: 3, body: 'approved final', review: true },
];
let worker, ended, exitResult, locked;

async function until(check, message, timeout = 6000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail(message);
}

function startWorker(preload) {
  exitResult = undefined;
  worker = spawn(
    process.execPath,
    [
      ...(preload ? ['--import', workerPreload] : []),
      join(source, 'scripts/workspace-worker.mjs'),
      directory,
      peerDirectory,
    ],
    {
      env: { ...process.env, AGENTLANE_STATE_DIR: root },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  let diagnostic = '';
  worker.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk.toString()).slice(-2048);
  });
  ended = once(worker, 'close').then(([code, signal]) => {
    exitResult = { code, signal, sqliteLockReported: /database is locked/i.test(diagnostic) };
    return exitResult;
  });
}

async function stopWorker() {
  if (!exitResult) worker.kill('SIGTERM');
  const result = await Promise.race([
    ended,
    delay(4000, undefined, { ref: false }).then(() =>
      assert.fail('Workspace worker did not stop.'),
    ),
  ]);
  worker = undefined;
  return result;
}

function execute(intent, args) {
  return client.callTool({
    name: 'runtime_execute',
    arguments: { adapter: 'workspace', intent, arguments: args },
  });
}

try {
  await writeFile(runtimeConfig, JSON.stringify({ workspace: directory }), { mode: 0o600 });
  await writeFile(
    routerPreload,
    `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const spawn = child.spawn;
child.spawn = (command, args, options) => spawn(command,
  args?.[0]?.endsWith('/workspace-mcp.js') ? ['--import', ${JSON.stringify(adapterPreload)}, ...args] : args, options);
syncBuiltinESMExports();
`,
  );
  await writeFile(
    adapterPreload,
    `
import { Workspace } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace.js')).href)};
import { writeFileSync } from 'node:fs';
const transaction = Workspace.prototype.transaction;
Workspace.prototype.transaction = function (...args) {
  if (args[1]?.waitForWriter === false) writeFileSync(${JSON.stringify(reached)}, '1');
  return transaction.apply(this, args);
};
`,
  );
  await writeFile(
    workerPreload,
    `
import { existsSync } from 'node:fs';
import { WorkspaceJobs } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace-jobs.js')).href)};
const tick = WorkspaceJobs.prototype.tick;
let paused = false;
WorkspaceJobs.prototype.tick = function (...args) {
  if (!paused && this.list().some((job) => job.id === 'staged' && job.progress === 1 && job.state === 'queued')) {
    paused = true;
    process.send('second-step-ready');
    const deadline = performance.now() + 4000;
    const scratch = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(${JSON.stringify(gate)})) {
      if (performance.now() >= deadline) throw Error('The fixture writer did not release the step gate.');
      Atomics.wait(scratch, 0, 0, 5);
    }
    process.send('second-step-claiming');
  }
  return tick.apply(this, args);
};
`,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', routerPreload, join(source, 'src/runtime-mcp.js'), runtimeConfig],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const submitted = await execute('submit', { id: 'staged', steps });
  assert(!submitted.isError, submitted.content[0]?.text);
  startWorker(true);
  await until(
    () => jobs.get('staged').state === 'waiting_for_approval',
    'First review did not appear.',
  );
  assert.equal(jobs.get('staged').progress, 1);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'checkpoint', version: 2 });
  const firstReview = jobs.review('staged');
  const ready = once(worker, 'message', { signal: AbortSignal.timeout(4000) });
  jobs.decide('staged', firstReview.receipt, true);
  assert.equal((await ready)[0], 'second-step-ready');
  peerJobs.submit('peer', [{ name: 'note', version: 1, body: 'peer progressed' }]);

  workspace.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const interactive = execute('edit', { name: 'note', version: 2, body: 'interactive edit' }).then(
    (reply) => ({ acknowledged: !reply.isError, code: reply.structuredContent?.code }),
    () => ({ acknowledged: false }),
  );
  await until(
    () =>
      readFile(reached, 'utf8').then(
        () => true,
        () => false,
      ),
    'Interactive writer did not wait.',
  );
  const claiming = once(worker, 'message', { signal: AbortSignal.timeout(3000) });
  const started = performance.now();
  await writeFile(gate, '1');
  assert.equal((await claiming)[0], 'second-step-claiming');
  await client.close();
  assert.equal((await interactive).acknowledged, false);
  let peerProgressMs;
  while (performance.now() - started < 2850) {
    if (peerProgressMs === undefined && peerJobs.get('peer').progress === 1)
      peerProgressMs = performance.now() - started;
    await delay(20);
  }
  const checkpoint = jobs.get('staged');
  assert.equal(checkpoint.progress, 1);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'checkpoint', version: 2 });
  const peerProgressWhileLocked = peerJobs.get('peer').progress;
  const stopped = await stopWorker();
  const survivedBusyWriter = stopped.code === 0 && stopped.signal === null;
  if (requireIsolation) {
    assert(survivedBusyWriter);
    assert.equal(peerProgressWhileLocked, 1);
    assert.deepEqual(stopped, { code: 0, signal: null, sqliteLockReported: false });
  }
  workspace.db.exec('ROLLBACK');
  locked = false;

  const beforeHold = workspace.ownershipEpoch();
  workspace.hold(true);
  const previousSample = jobs.workerStatus().seen;
  startWorker(false);
  await until(
    () => jobs.workerStatus().seen > previousSample,
    'The replacement worker did not sample the held workspace.',
  );
  assert.equal(workspace.ownershipEpoch(), beforeHold + 1);
  assert.equal(jobs.get('staged').progress, 1);
  workspace.hold(false);
  await until(
    () => jobs.get('staged').state === 'waiting_for_approval',
    'Second review did not appear.',
  );
  assert.equal(jobs.get('staged').progress, 2);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'approved second', version: 3 });
  assert.throws(() => jobs.decide('staged', firstReview.receipt, true), /stale/);
  jobs.decide('staged', jobs.review('staged').receipt, true);
  await until(
    () => jobs.get('staged').state === 'completed' && peerJobs.get('peer').state === 'completed',
    'Jobs did not finish.',
  );
  assert.deepEqual({ ...workspace.read('note') }, { body: 'approved final', version: 4 });
  assert.deepEqual({ ...peer.read('note') }, { body: 'peer progressed', version: 2 });
  assert.equal(workspace.ownershipEpoch(), beforeHold + 2);
  console.log(
    JSON.stringify({
      survivedBusyWriter,
      peerProgressWhileLocked,
      peerProgressMs,
      workerExit: stopped,
      interactiveEditCommitted: false,
      checkpointAfterDisconnect: checkpoint.progress,
      heldEpochPreserved: true,
      staleReviewRefused: true,
      finalWorkspaceVersion: 4,
      finalPeerVersion: 2,
    }),
  );
} finally {
  if (locked) workspace.db.exec('ROLLBACK');
  if (worker) {
    if (!exitResult) worker.kill('SIGKILL');
    await ended;
  }
  await client.close();
  workspace.close();
  peer.close();
  await rm(root, { recursive: true, force: true });
}
