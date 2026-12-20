import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ExecutionQueue } from '../src/execution-queue.js';
const sentinel = 'PRIVATE_EXECUTION_RETIREMENT_SENTINEL_938217450';
function fixture(t, kind = 'terminal') {
  const root = mkdtempSync(join(tmpdir(), 'execution-retention-'));
  const directory = join(root, 'queue');
  const q = new ExecutionQueue(directory, 'fixture-socket', 'fixture-image', true, kind);
  t.after(() => {
    try {
      q.close();
    } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  return { q, directory, path: join(directory, 'queue.sqlite') };
}
function bytes(path) {
  return ['', '-wal', '-journal']
    .filter((s) => existsSync(path + s))
    .map((s) => readFileSync(path + s));
}
for (const kind of ['terminal', 'managed', 'browser']) {
  test(`${kind} retirement preserves identity, outcome and review evidence`, (t) => {
    const { q, path } = fixture(t, kind);
    const id = randomUUID();
    q.submit(id, sentinel);
    const job = q.claim();
    q.checkpoint(job, 3);
    q.finish(job, { output: sentinel }, 'outcome_unknown');
    assert.throws(() => q.retirePayload(id));
    if (kind === 'browser') q.reconcileBrowser(id, job.run, 'a'.repeat(64), 'completed');
    else q.db.prepare("UPDATE job SET state='completed' WHERE id=?").run(id);
    const before = q.status(id);
    assert(bytes(path).some((b) => b.includes(sentinel)));
    const retired = q.retirePayload(id);
    assert.equal(retired.checkpointPending, false);
    assert(bytes(path).every((b) => !b.includes(sentinel)));
    assert.deepEqual(q.status(id), { ...before, result: null });
    assert.equal(q.submit(id, sentinel).state, 'completed');
    assert.throws(() => q.submit(id, 'changed'));
    assert.equal(q.claim(), undefined);
    assert.equal(q.retirePayload(id).recorded, retired.recorded);
  });
}
test('active, suspended and unresolved review jobs retain their payloads', (t) => {
  const { q } = fixture(t);
  for (const state of [
    'queued',
    'suspended',
    'running',
    'cancelling',
    'needs_review',
    'outcome_unknown',
  ]) {
    const id = randomUUID();
    q.submit(id, sentinel);
    q.db
      .prepare('UPDATE job SET state=?,result=? WHERE id=?')
      .run(state, JSON.stringify({ sentinel }), id);
    assert.throws(() => q.retirePayload(id));
    assert.equal(q.db.prepare('SELECT script FROM job WHERE id=?').get(id).script, sentinel);
    assert.equal(q.status(id).result.sentinel, sentinel);
  }
  assert.throws(() => q.retirePayload('all'));
  assert.throws(() => q.retirePayload(randomUUID()));
});
test('WAL snapshots report pending cleanup until explicit retry', (t) => {
  const { q, path } = fixture(t);
  q.db.exec('PRAGMA journal_mode=WAL');
  const id = randomUUID();
  q.submit(id, sentinel);
  const job = q.claim();
  q.finish(job, { sentinel }, 'failed');
  const reader = new DatabaseSync(path);
  t.after(() => reader.close());
  reader.exec('BEGIN');
  assert(reader.prepare('SELECT result FROM job').get().result.includes(sentinel));
  assert.equal(q.retirePayload(id).checkpointPending, true);
  assert.equal(q.status(id).result, null);
  assert(reader.prepare('SELECT result FROM job').get().result.includes(sentinel));
  assert(bytes(path).some((b) => b.includes(sentinel)));
  reader.exec('COMMIT');
  assert.equal(q.retirePayload(id).checkpointPending, false);
  assert(bytes(path).every((b) => !b.includes(sentinel)));
});
test('existing queues migrate without losing identity or reconciliation', (t) => {
  const { q, directory } = fixture(t, 'browser');
  const id = randomUUID();
  q.submit(id, sentinel);
  const job = q.claim();
  q.finish(job, { sentinel }, 'outcome_unknown');
  q.reconcileBrowser(id, job.run, 'b'.repeat(64), 'failed');
  q.db.exec('DROP TABLE payload_retirement; PRAGMA secure_delete=OFF');
  q.close();
  const migrated = ExecutionQueue.openForOperator(directory);
  try {
    assert.equal(migrated.db.prepare('PRAGMA secure_delete').get().secure_delete, 1);
    const before = migrated.status(id);
    migrated.retirePayload(id);
    assert.deepEqual(migrated.status(id), { ...before, result: null });
    assert.equal(migrated.submit(id, sentinel).state, 'failed');
  } finally {
    migrated.close();
  }
});
test('unsafe SQLite sidecars are rejected before opening', (t) => {
  const { q, directory, path } = fixture(t);
  q.close();
  symlinkSync('queue.sqlite', path + '-journal');
  assert.throws(() => ExecutionQueue.openForOperator(directory), /sidecars/);
});
