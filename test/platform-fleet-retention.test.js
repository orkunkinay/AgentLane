import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Fleet } from '../src/platform/fleet.js';
const hash = 'a'.repeat(64),
  sentinel = 'PRIVATE_SYNTHETIC_PURGE_SENTINEL_987654321';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fleet-retention-')),
    dir = join(root, 'queue');
  const f = Fleet.init(dir, 'tenant', hash);
  t.after(() => {
    f.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { f, dir, path: join(dir, 'fleet.sqlite') };
}
const sleep = () => new Promise((r) => setTimeout(r, 10));
function bytes(path) {
  return ['', '-wal', '-journal']
    .filter((s) => existsSync(path + s))
    .map((s) => readFileSync(path + s));
}
test('purge removes synthetic content from main/WAL and retains duplicate suppression', async (t) => {
  const { f, path } = fixture(t);
  f.db.exec('PRAGMA journal_mode=WAL');
  f.submit({ id: 'done', payload: { sentinel } });
  const lease = f.claim({ workerId: 'w' });
  f.dispatched(lease);
  f.finish(lease, 'succeeded', { sentinel });
  assert(bytes(path).some((b) => b.includes(sentinel)));
  await sleep();
  const report = f.purge({ before: Date.now() });
  assert.equal(report.disposed, 1);
  assert.equal(report.checkpointPending, false);
  assert(report.audits > 0);
  assert(bytes(path).every((b) => !b.includes(sentinel)));
  assert.equal(f.submit({ id: 'done', payload: { sentinel } }).state, 'succeeded');
  assert.equal(f.claim({ workerId: 'repeat' }), null);
  assert.equal(f.status('done', { includePrivate: true }).payload, null);
  assert.equal(f.retentionStatus().privateTerminalJobs, 0);
});
test('reader snapshot makes physical purge pending until explicit retry', async (t) => {
  const { f, path } = fixture(t);
  f.db.exec('PRAGMA journal_mode=WAL');
  f.submit({ id: 'done', payload: { sentinel } });
  const lease = f.claim({ workerId: 'w' });
  f.finish(lease, 'succeeded', { sentinel });
  const reader = new DatabaseSync(path);
  t.after(() => reader.close());
  reader.exec('BEGIN');
  assert(reader.prepare('SELECT payload FROM jobs').get().payload.includes(sentinel));
  await sleep();
  const pending = f.purge({ before: Date.now() });
  assert.equal(pending.checkpointPending, true);
  assert.equal(f.status('done', { includePrivate: true }).payload, null);
  assert(bytes(path).some((b) => b.includes(sentinel)));
  assert(reader.prepare('SELECT payload FROM jobs').get().payload.includes(sentinel));
  reader.exec('COMMIT');
  const complete = f.purge({ before: Date.now() });
  assert.equal(complete.checkpointPending, false);
  assert(bytes(path).every((b) => !b.includes(sentinel)));
});
test('active unknown and just-finished jobs keep private state; cross-tenant grant denied', async (t) => {
  const { f, dir } = fixture(t);
  const before = Date.now();
  await sleep();
  f.submit({ id: 'unknown', payload: { protected: 'unknown' } });
  const unknown = f.claim({ workerId: 'w' });
  f.dispatched(unknown);
  f.finish(unknown, 'unknown');
  f.submit({ id: 'running', payload: { protected: 'running' } });
  f.claim({ workerId: 'w', capacity: 3 });
  f.submit({ id: 'done', payload: { protected: 'recent' } });
  const done = f.claim({ workerId: 'w', capacity: 3 });
  f.finish(done, 'succeeded', { protected: 'recent' });
  assert.equal(f.purge({ before }).disposed, 0);
  assert.equal(f.status('done', { includePrivate: true }).result.protected, 'recent');
  await sleep();
  assert.equal(f.purge({ before: Date.now() }).disposed, 1);
  assert.equal(f.status('unknown', { includePrivate: true }).payload.protected, 'unknown');
  assert.equal(f.status('running', { includePrivate: true }).payload.protected, 'running');
  assert.throws(() => new Fleet(dir, 'other', hash), /GRANT_MISMATCH/);
  assert.throws(() => new Fleet(dir, 'tenant', 'b'.repeat(64)), /GRANT_MISMATCH/);
  assert.equal(f.retentionStatus().protectedJobs, 2);
});

test('purge cannot erase a previously copied backup', async (t) => {
  const { f, path, dir } = fixture(t);
  f.submit({ id: 'backup', payload: { sentinel } });
  const lease = f.claim({ workerId: 'w' });
  f.finish(lease, 'succeeded', { sentinel });
  const backup = join(dir, 'operator-backup.sqlite');
  copyFileSync(path, backup);
  assert(readFileSync(backup).includes(sentinel));
  await sleep();
  assert.equal(f.purge({ before: Date.now() }).checkpointPending, false);
  assert(bytes(path).every((b) => !b.includes(sentinel)));
  assert(readFileSync(backup).includes(sentinel));
});
