import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireIsolation = process.argv.includes('--require-isolation');
const root = await mkdtemp(join(tmpdir(), 'al-worker-startup-'));
const lockedDir = join(root, 'locked');
const peerDir = join(root, 'ready');
const preload = join(root, 'startup-probe.mjs');
const locked = new Workspace(lockedDir, [{ name: 'note', body: 'locked initial' }]);
const peer = new Workspace(peerDir, [{ name: 'note', body: 'peer initial' }]);
const lockedJobs = new WorkspaceJobs(locked);
const peerJobs = new WorkspaceJobs(peer);
let worker, ended, exitReport, lockHeld;

function launch(directories, observe = false) {
  exitReport = undefined;
  const started = performance.now();
  worker = spawn(
    process.execPath,
    [
      ...(observe ? ['--import', preload] : []),
      join(source, 'scripts/workspace-worker.mjs'),
      ...directories,
    ],
    {
      env: { ...process.env, AGENTLANE_STATE_DIR: root },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  const ready = {};
  let diagnostic = '';
  worker.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk.toString()).slice(-2048);
  });
  worker.on('message', (workspace) => {
    ready[workspace] ??= performance.now() - started;
  });
  ended = once(worker, 'close').then(([code, signal]) => {
    exitReport = {
      code,
      signal,
      lockReported: /database is locked/i.test(diagnostic),
      invalidPathReported: /ENOENT|private directory/i.test(diagnostic),
    };
    return exitReport;
  });
  return { started, ready };
}

async function within(predicate, message, timeout = 6000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await delay(15);
  }
  assert.fail(message);
}

function hasEpoch() {
  return locked.db
    .prepare('PRAGMA table_info(ownership)')
    .all()
    .some(({ name }) => name === 'epoch');
}

try {
  await writeFile(
    preload,
    `
import { realpathSync } from 'node:fs';
import { WorkspaceJobs } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace-jobs.js')).href)};
const hasWork = WorkspaceJobs.prototype.hasWork;
const seen = new WeakSet();
WorkspaceJobs.prototype.hasWork = function () {
  if (!seen.has(this)) {
    seen.add(this);
    const { file } = this.db.prepare('PRAGMA database_list').get();
    process.send(realpathSync(file) === realpathSync(${JSON.stringify(join(peerDir, 'workspace.sqlite'))}) ? 'peer' : 'locked');
  }
  return hasWork.call(this);
};
`,
  );
  lockedJobs.submit('locked', [{ name: 'note', version: 1, body: 'migrated and committed' }]);
  peerJobs.submit('peer', [{ name: 'note', version: 1, body: 'peer committed' }]);
  // Restore the old ownership schema so startup must migrate the locked workspace.
  locked.db.exec('ALTER TABLE ownership DROP COLUMN epoch');
  locked.db.exec('BEGIN IMMEDIATE');
  lockHeld = true;
  const first = launch([lockedDir, peerDir], true);
  let peerCommitMs;
  while (performance.now() - first.started < 2850) {
    if (peerCommitMs === undefined && peerJobs.get('peer').state === 'completed')
      peerCommitMs = performance.now() - first.started;
    await delay(15);
  }
  assert.equal(hasEpoch(), false);
  assert.equal(lockedJobs.get('locked').progress, 0);
  if (!requireIsolation)
    await within(
      () => exitReport !== undefined,
      'Baseline worker did not finish its SQLite lock wait.',
      3000,
    );
  const initialExit = exitReport;
  if (requireIsolation) {
    assert.equal(initialExit, undefined);
    assert(Number.isFinite(first.ready.peer));
    assert(Number.isFinite(peerCommitMs));
    assert.equal(first.ready.locked, undefined);
  } else {
    assert(initialExit?.lockReported);
    assert.equal(peerCommitMs, undefined);
  }
  const unlockedAt = performance.now();
  locked.db.exec('ROLLBACK');
  lockHeld = false;
  const sameWorker = !initialExit;
  if (!sameWorker) launch([lockedDir, peerDir]);
  await within(
    () =>
      lockedJobs.get('locked').state === 'completed' && peerJobs.get('peer').state === 'completed',
    'Queues did not finish after unlock.',
  );
  assert(hasEpoch());
  assert.deepEqual({ ...locked.read('note') }, { body: 'migrated and committed', version: 2 });
  assert.deepEqual({ ...peer.read('note') }, { body: 'peer committed', version: 2 });
  const lockedCommitAfterUnlockMs = performance.now() - unlockedAt;
  worker.kill('SIGTERM');
  assert.equal((await ended).code, 0);

  peerJobs.submit('untouched', [{ name: 'note', version: 2, body: 'unexpected commit' }]);
  launch([peerDir, join(root, 'missing')]);
  const invalid = await ended;
  assert(invalid.invalidPathReported && invalid.code !== 0);
  assert.equal(peerJobs.get('untouched').progress, 0);
  assert.equal(peer.read('note').version, 2);
  console.log(
    JSON.stringify({
      initialExit,
      peerQueueObservedMs: first.ready.peer ?? null,
      peerCommitWhileLockedMs: peerCommitMs ?? null,
      sameWorkerAfterUnlock: sameWorker,
      lockedCommitAfterUnlockMs,
      legacyOwnershipMigrated: true,
      invalidPathRefusedBeforeWork: true,
      bothRevisionsVerified: true,
    }),
  );
} finally {
  if (lockHeld) locked.db.exec('ROLLBACK');
  if (worker && !exitReport) {
    worker.kill('SIGKILL');
    await ended;
  }
  locked.close();
  peer.close();
  await rm(root, { recursive: true, force: true });
}
