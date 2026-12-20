import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Fleet } from '../src/platform/fleet.js';
const grant = 'a'.repeat(64);
const sentinel = 'PRIVATE_STOPPED_BACKUP_SYNTHETIC_20261220';
const suffixes = ['', '-wal', '-shm', '-journal'];
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'backup-recovery-')),
    live = join(root, 'live');
  const handles = new Set();
  const open = (directory) => {
    const f = new Fleet(directory, 'tenant', grant);
    handles.add(f);
    return f;
  };
  const close = (f) => {
    f.close();
    handles.delete(f);
  };
  const initial = Fleet.init(live, 'tenant', grant, { capacity: 1 });
  handles.add(initial);
  t.after(() => {
    for (const f of handles) f.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, live, initial, open, close };
}
function bundle(source, target, { mainOnly = false } = {}) {
  mkdirSync(target, { mode: 0o700 });
  for (const suffix of mainOnly ? [''] : suffixes) {
    const path = join(source, 'fleet.sqlite' + suffix);
    if (existsSync(path)) {
      const dest = join(target, 'fleet.sqlite' + suffix);
      copyFileSync(path, dest);
      chmodSync(dest, 0o600);
    }
  }
}
function digests(directory) {
  return Object.fromEntries(
    suffixes
      .filter((s) => existsSync(join(directory, 'fleet.sqlite' + s)))
      .map((s) => [
        s,
        createHash('sha256')
          .update(readFileSync(join(directory, 'fleet.sqlite' + s)))
          .digest('hex'),
      ]),
  );
}
function contains(directory, value) {
  return suffixes.some(
    (s) =>
      existsSync(join(directory, 'fleet.sqlite' + s)) &&
      readFileSync(join(directory, 'fleet.sqlite' + s)).includes(value),
  );
}

test('stopped WAL bundle restores committed queue and pause that a main-only copy loses', async (t) => {
  const f = setup(t);
  f.close(f.initial);
  const module = new URL('../src/platform/fleet.js', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {Fleet} from ${JSON.stringify(module)};const f=new Fleet(process.argv[1],'tenant','${grant}');f.db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');f.control('pause');f.submit({id:'wal-committed',payload:{fixture:'committed'}});process.send('durable');setInterval(()=>{},1000);`,
      f.live,
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const exit = once(child, 'exit');
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(10000) }),
    exit.then(() => {
      throw Error('Synthetic writer exited before commit: ' + stderr);
    }),
  ]);
  child.kill('SIGKILL');
  await exit; // No queue process remains when the files are copied.
  assert(existsSync(join(f.live, 'fleet.sqlite-wal')));
  const archive = join(f.root, 'archive'),
    main = join(f.root, 'main-only'),
    restored = join(f.root, 'restored');
  bundle(f.live, archive);
  const archiveHashes = digests(archive);
  bundle(archive, main, { mainOnly: true });
  bundle(archive, restored);
  const incomplete = new DatabaseSync(join(main, 'fleet.sqlite'), { readOnly: true });
  try {
    assert.equal(
      incomplete.prepare("SELECT id FROM jobs WHERE id='wal-committed'").get(),
      undefined,
    );
    assert.equal(incomplete.prepare('SELECT paused FROM grant_record').get().paused, 0);
  } finally {
    incomplete.close();
  }
  const queue = f.open(restored);
  assert.equal(queue.stats().paused, true);
  assert.equal(queue.status('wal-committed').state, 'queued');
  assert.equal(queue.claim({ workerId: 'quarantined' }), null);
  assert.equal(queue.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  f.close(queue);
  assert.deepEqual(digests(archive), archiveHashes);
});

test('stale stopped backup cannot prove a later effect and remains quarantined until explicit cancellation', (t) => {
  const f = setup(t),
    job = { id: 'once', payload: { action: 'synthetic local effect' } };
  f.initial.submit(job);
  f.initial.control('pause');
  f.close(f.initial);
  const archive = join(f.root, 'archive');
  bundle(f.live, archive);
  const hashes = digests(archive);
  const live = f.open(f.live);
  live.control('resume');
  const lease = live.claim({ workerId: 'original' });
  live.dispatched(lease);
  const receipt = { id: lease.id, attempt: lease.attempt, epoch: lease.epoch, effectCount: 1 };
  const receiptPath = join(f.root, 'independent-receipt.json');
  writeFileSync(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
  live.finish(lease, 'succeeded', { fixture: 'external receipt checked' });
  live.control('pause');
  f.close(live);
  const restored = join(f.root, 'restored');
  bundle(archive, restored);
  const queue = f.open(restored);
  assert.equal(queue.stats().paused, true);
  assert.equal(queue.status('once').state, 'queued');
  assert.equal(queue.claim({ workerId: 'must-not-resume' }), null);
  const independent = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(independent.effectCount, 1);
  assert.equal(independent.id, queue.status('once').id);
  assert.throws(
    () =>
      queue.control('reconcile', {
        id: 'once',
        outcome: 'succeeded',
        attempt: independent.attempt,
        epoch: independent.epoch,
        evidenceDigest: createHash('sha256').update(readFileSync(receiptPath)).digest('hex'),
      }),
    /INVALID_RECONCILIATION/,
  );
  // The existing API cannot mark this stale queued row successful. The operator
  // preserves the external receipt and cancels it instead of dispatching it again.
  queue.control('cancel', { id: 'once' });
  assert.equal(queue.submit(job).state, 'cancelled');
  queue.control('resume');
  assert.equal(queue.claim({ workerId: 'reviewed-resume' }), null);
  assert.equal(JSON.parse(readFileSync(receiptPath, 'utf8')).effectCount, 1);
  assert.equal(queue.timeline('once').filter((row) => row.state === 'dispatched').length, 0);
  assert.deepEqual(digests(archive), hashes);
});

test('restoring a pre-purge backup reintroduces private data and requires renewed retention review', async (t) => {
  const f = setup(t),
    job = { id: 'private-done', payload: { sentinel } };
  f.initial.db.exec('PRAGMA journal_mode=WAL');
  f.initial.submit(job);
  const lease = f.initial.claim({ workerId: 'original' });
  f.initial.dispatched(lease);
  f.initial.finish(lease, 'succeeded', { sentinel });
  f.initial.control('pause');
  f.close(f.initial);
  const archive = join(f.root, 'archive');
  bundle(f.live, archive);
  const hashes = digests(archive);
  assert(contains(archive, sentinel));
  const live = f.open(f.live);
  await delay(10);
  const purged = live.purge({ before: Date.now() });
  assert.equal(purged.checkpointPending, false);
  assert.equal(live.status(job.id, { includePrivate: true }).payload, null);
  assert(!contains(f.live, sentinel));
  f.close(live);
  assert(contains(archive, sentinel));
  const restored = join(f.root, 'restored');
  bundle(archive, restored);
  const queue = f.open(restored);
  assert.equal(queue.stats().paused, true);
  assert.equal(queue.status(job.id, { includePrivate: true }).payload.sentinel, sentinel);
  assert.equal(queue.status(job.id, { includePrivate: true }).result.sentinel, sentinel);
  assert.equal(queue.claim({ workerId: 'quarantined' }), null);
  assert.equal(queue.purge({ before: Date.now() }).checkpointPending, false);
  assert.equal(queue.status(job.id, { includePrivate: true }).payload, null);
  assert(!contains(restored, sentinel));
  assert.equal(queue.submit(job).state, 'succeeded');
  assert.deepEqual(digests(archive), hashes);
  assert(contains(archive, sentinel));
});

test('stopped unknown-attempt backup retains uncertainty and reservations after restore', (t) => {
  const f = setup(t),
    job = { id: 'uncertain', payload: { fixture: 'review required' } };
  f.initial.submit(job);
  const lease = f.initial.claim({ workerId: 'original' });
  f.initial.dispatched(lease);
  f.initial.finish(lease, 'unknown');
  f.initial.control('pause');
  f.close(f.initial);
  const archive = join(f.root, 'archive'),
    restored = join(f.root, 'restored');
  bundle(f.live, archive);
  bundle(archive, restored);
  const queue = f.open(restored);
  assert.equal(queue.stats().paused, true);
  assert.equal(queue.stats().activeCost, 1);
  assert.equal(queue.status(job.id).attempt, lease.attempt);
  assert.equal(queue.status(job.id).state, 'unknown');
  queue.control('cancel', { id: job.id });
  assert.equal(queue.status(job.id).state, 'unknown');
  assert.equal(queue.purge({ before: Date.now() }).disposed, 0);
  assert.deepEqual(queue.status(job.id, { includePrivate: true }).payload, job.payload);
  assert.equal(queue.submit(job).state, 'unknown');
  assert.throws(() => queue.finish(lease, 'succeeded'), /STALE_LEASE/);
  assert.equal(queue.claim({ workerId: 'quarantined' }), null);
});
