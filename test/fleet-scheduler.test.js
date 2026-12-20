import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fleet } from '../src/platform/fleet.js';
const hash = 'a'.repeat(64);
function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fleet-scheduler-'));
  const dir = join(root, 'queue');
  const fleet = Fleet.init(dir, 'tenant', hash, options);
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { fleet, dir };
}
test('blocked dependencies propagate transitively independent of row order', (t) => {
  const { fleet: f } = setup(t);
  for (let i = 0; i < 5; i++)
    f.submit({ id: 'j' + i, payload: {}, dependencies: i ? ['j' + (i - 1)] : [] });
  const root = f.claim({ workerId: 'worker' });
  f.finish(root, 'failed');
  assert.equal(f.claim({ workerId: 'worker' }), null);
  for (let i = 1; i < 5; i++) assert.equal(f.status('j' + i).state, 'blocked');
});
test('oversize jobs are refused and legacy impossible jobs fail rather than starve', (t) => {
  const { fleet: f } = setup(t, { capacity: 1 });
  assert.throws(() => f.submit({ id: 'impossible', payload: {}, cost: 2 }), /INVALID_JOB/);
  f.submit({ id: 'legacy', payload: {} });
  f.db.prepare('UPDATE jobs SET cost=2 WHERE id=?').run('legacy');
  f.submit({ id: 'dependent', payload: {}, dependencies: ['legacy'] });
  assert.equal(f.claim({ workerId: 'worker' }), null);
  assert.equal(f.status('legacy').state, 'failed');
  assert.equal(f.status('dependent').state, 'blocked');
});
test('reclaims and pause resume preserve the first retained deadline', (t) => {
  const original = Date.now;
  let clock = 100000;
  Date.now = () => clock;
  t.after(() => {
    Date.now = original;
  });
  const { fleet: f } = setup(t, { leaseMs: 100 });
  f.submit({ id: 'job', payload: {}, timeoutMs: 1000 });
  const first = f.claim({ workerId: 'one' });
  clock += 150;
  const second = f.claim({ workerId: 'two' });
  assert.equal(second.deadline, first.deadline);
  f.control('pause');
  f.control('resume');
  const third = f.claim({ workerId: 'three' });
  assert.equal(third.deadline, first.deadline);
  clock = first.deadline;
  assert.equal(f.claim({ workerId: 'four' }), null);
  assert.equal(f.status('job').state, 'failed');
});
test('dispatch is single use but local completion without dispatch remains supported', (t) => {
  const { fleet: f } = setup(t);
  f.submit({ id: 'job', payload: {} });
  const lease = f.claim({ workerId: 'one' });
  f.dispatched(lease);
  assert.throws(() => f.dispatched(lease), /STALE_LEASE/);
  assert.equal(f.timeline('job').filter((e) => e.state === 'dispatched').length, 1);
  f.finish(lease, 'succeeded');
  f.submit({ id: 'local', payload: {} });
  f.finish(f.claim({ workerId: 'one' }), 'succeeded');
  assert.equal(f.status('local').state, 'succeeded');
});
test('expired dispatched attempts remain unknown with capacity held', (t) => {
  const original = Date.now;
  let clock = 100000;
  Date.now = () => clock;
  t.after(() => {
    Date.now = original;
  });
  const { fleet: f } = setup(t, { capacity: 1, leaseMs: 100 });
  f.submit({ id: 'job', payload: {}, timeoutMs: 1000 });
  const lease = f.claim({ workerId: 'one' });
  f.dispatched(lease);
  clock = lease.deadline;
  assert.equal(f.claim({ workerId: 'two' }), null);
  assert.equal(f.status('job').state, 'unknown');
  assert.equal(f.stats().activeCost, 1);
});
test('time-based disposal and cleanup use terminal age and preserve dependencies', (t) => {
  const original = Date.now;
  let clock = 100000;
  Date.now = () => clock;
  t.after(() => {
    Date.now = original;
  });
  const { fleet: f } = setup(t);
  f.submit({ id: 'job', payload: { private: 'data' } });
  const lease = f.claim({ workerId: 'one' });
  clock += 100;
  f.finish(lease, 'succeeded', { private: 'result' });
  assert.equal(f.dispose({ before: clock - 1 }).disposed, 0);
  assert.equal(f.cleanup({ before: clock - 1 }).removed, 0);
  clock++;
  assert.equal(f.dispose({ before: clock }).disposed, 1);
  f.submit({ id: 'dependent', payload: {}, dependencies: ['job'] });
  assert.equal(f.cleanup({ before: clock }).removed, 0);
  f.control('cancel', { id: 'dependent' });
  clock++;
  const removed = f.cleanup({ before: clock }).removed + f.cleanup({ before: clock }).removed;
  assert.equal(removed, 2);
});

test('ten thousand dependency metadata rows propagate once without payload scans', (t) => {
  const { fleet: f } = setup(t, { maxJobs: 10000, capacity: 1 });
  f.tx(() => {
    const insert = f.db.prepare(
      "INSERT INTO jobs(id,digest,payload,dependencies,resources,priority,cost,timeout,created,state,dispatched) VALUES(?,'fixture',?,?,'[]',0,1,60000,?,'queued',0)",
    );
    for (let i = 9999; i >= 0; i--)
      insert.run(
        'j' + i,
        JSON.stringify({ private: 'x'.repeat(256) }),
        JSON.stringify(i ? ['j' + (i - 1)] : []),
        Date.now(),
      );
    f.db.prepare("UPDATE jobs SET state='failed',terminal_at=? WHERE id='j0'").run(Date.now());
  });
  const started = performance.now();
  assert.equal(f.claim({ workerId: 'worker' }), null);
  assert.equal(f.stats().states.blocked, 9999);
  assert.equal(f.monitoring().events.blocked, 9999);
  assert.equal(f.claim({ workerId: 'worker' }), null);
  assert.equal(f.monitoring().events.blocked, 9999);
  t.diagnostic(JSON.stringify({ rows: 10000, propagationMs: performance.now() - started }));
});

test('existing retained deadlines survive reopen and terminal migration retains recent results', (t) => {
  const original = Date.now;
  let clock = 100000;
  Date.now = () => clock;
  t.after(() => {
    Date.now = original;
  });
  const { fleet: f, dir } = setup(t);
  f.submit({ id: 'job', payload: {} });
  const lease = f.claim({ workerId: 'first' });
  f.control('pause');
  f.control('resume');
  const reopened = new Fleet(dir, 'tenant', hash);
  t.after(() => reopened.close());
  assert.equal(reopened.claim({ workerId: 'second' }).deadline, lease.deadline);
  reopened.control('cancel', { id: 'job' });
  f.db.exec('ALTER TABLE jobs DROP COLUMN terminal_at');
  clock += 100;
  const migrated = new Fleet(dir, 'tenant', hash);
  t.after(() => migrated.close());
  assert.equal(migrated.cleanup({ before: clock - 1 }).removed, 0);
  assert.equal(migrated.status('job').state, 'cancelled');
});
