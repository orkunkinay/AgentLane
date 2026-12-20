import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFleet, submitCollection, validateConfig, workOnce } from '../src/platform/worker.js';

const start = 1800000000000;
const job = { id: 'first', payload: { count: 7 } };
const collection = {
  id: 'first',
  path: '/',
  fields: [{ name: 'title', role: 'heading', type: 'string' }],
};
function fixture(t) {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const root = mkdtempSync(join(tmpdir(), 'deadline-'));
  const config = validateConfig({
    tenant: 'deadline',
    directory: join(root, 'queue'),
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    paths: ['/'],
    capacity: 2,
    leaseMs: 1000,
  });
  let fleet = openFleet(config, { init: true });
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    fleet,
    config,
    advance(ms) {
      now += ms;
    },
    reopen() {
      fleet.close();
      fleet = openFleet(config);
      return fleet;
    },
  };
}
function claim(fleet) {
  return fleet.claim({ capacity: 2, workerId: 'worker' });
}

test('absolute expiry rejects invalid input without interpreting a misspelling or accessor as permission to run indefinitely', (t) => {
  const { fleet, config } = fixture(t);
  for (const deadline of [null, '1800000000001', 0, -1, start + 1.5, NaN, Infinity, 2 ** 53]) {
    assert.throws(() => fleet.submit({ ...job, deadline }), { code: 'INVALID_JOB' });
    assert.throws(
      () => submitCollection(fleet, config, { ...collection, deadline }),
      /Invalid collection job/,
    );
  }
  let invoked = false;
  const accessor = {
    get deadline() {
      invoked = true;
      return start + 1;
    },
  };
  for (const input of [
    { ...job, deadlineMs: start + 1 },
    Object.assign(Object.create({ deadline: start }), job),
    Object.defineProperties({ ...job }, Object.getOwnPropertyDescriptors(accessor)),
  ]) {
    assert.throws(() => fleet.submit(input), { code: 'INVALID_JOB' });
  }
  assert.equal(invoked, false);
  for (const deadline of [start - 1, start])
    assert.throws(() => fleet.submit({ ...job, deadline }), { code: 'DEADLINE_EXPIRED' });
  assert.equal(fleet.status(job.id), null);
});

test('undated jobs keep the old digest, a duplicate dated job cannot extend or remove its budget after expiry', (t) => {
  const { fleet, advance } = fixture(t);
  assert.equal(fleet.submit(job).deadline, null);
  const expected = createHash('sha256')
    .update(JSON.stringify([JSON.stringify(job.payload), [], [], 0, 60000, 1]))
    .digest('hex');
  assert.equal(fleet.db.prepare('SELECT digest FROM jobs').get().digest, expected);
  assert.equal(fleet.submit(job).state, 'queued');
  const { id, deadline } = { id: 'timed', deadline: start + 10 };
  assert.equal(fleet.submit({ ...job, id, deadline }).deadline, deadline);
  advance(10);
  assert.equal(claim(fleet).id, job.id);
  assert.equal(fleet.submit({ ...job, id, deadline }).state, 'failed');
  for (const replacement of [undefined, start + 1000])
    assert.throws(() => fleet.submit({ ...job, id, deadline: replacement }), {
      code: 'ID_CONFLICT',
    });
});

test('expired queued work and transitive dependents cannot acquire a lease across restart even at zero available capacity', (t) => {
  const { fleet, advance, reopen } = fixture(t);
  fleet.submit({ ...job, id: 'busy', cost: 2 });
  const busy = claim(fleet);
  fleet.submit({ ...job, deadline: start + 200 });
  fleet.submit({ ...job, id: 'child', dependencies: [job.id] });
  fleet.submit({ ...job, id: 'grandchild', dependencies: ['child'] });
  fleet.submit({ ...job, id: 'independent' });
  advance(200);
  const next = reopen();
  assert.equal(claim(next), null);
  assert.equal(next.status(job.id).state, 'failed');
  assert.equal(next.status(job.id).attempt, null);
  assert.equal(next.status('child').state, 'blocked');
  assert.equal(next.status('grandchild').state, 'blocked');
  next.finish(busy, 'succeeded');
  assert.equal(claim(next).id, 'independent');
});

test('first claim takes the tighter bound and heartbeats, expired leases and pauses never renew it', (t) => {
  const { fleet, advance, reopen } = fixture(t);
  fleet.submit({ ...job, timeoutMs: 2500, deadline: start + 5000 });
  advance(500);
  const first = claim(fleet);
  assert.equal(first.deadline, start + 3000);
  advance(800);
  fleet.heartbeat(first);
  advance(1000);
  const next = reopen();
  const second = claim(next);
  assert.notEqual(second.attempt, first.attempt);
  assert.equal(second.deadline, first.deadline);
  next.control('pause');
  advance(699);
  next.control('resume');
  const last = claim(next);
  assert.equal(last.deadline, first.deadline);
  next.heartbeat(last);
  advance(1);
  assert.throws(() => next.dispatched(last), { code: 'STALE_LEASE' });
  assert.equal(claim(next), null);
  assert.equal(next.status(job.id).state, 'failed');
});

test('a deadline crossing inside admission is checked again before claim', (t) => {
  const { fleet, advance } = fixture(t);
  fleet.submit({ ...job, deadline: start + 5 });
  const recover = fleet.recover.bind(fleet);
  t.mock.method(fleet, 'recover', (...args) => {
    recover(...args);
    advance(5);
  });
  assert.equal(claim(fleet), null);
  assert.equal(fleet.status(job.id).state, 'failed');
  assert.equal(fleet.status(job.id).attempt, null);
});

test('time runs out after dispatch, the exact attempt holds its resource until reconciliation', (t) => {
  const { fleet, advance, reopen } = fixture(t);
  const shared = { ...job, resources: ['resource'] };
  fleet.submit({ ...shared, deadline: start + 400 });
  const lease = claim(fleet);
  assert.equal(lease.deadline, start + 400);
  fleet.dispatched(lease);
  fleet.submit({ ...shared, id: 'waiting' });
  advance(400);
  const next = reopen();
  assert.throws(() => next.finish(lease, 'succeeded', { private: 'late' }), {
    code: 'STALE_LEASE',
  });
  assert.equal(claim(next), null);
  assert.equal(next.status(job.id).state, 'unknown');
  assert.equal(next.status(job.id, { includePrivate: true }).result, null);
  next.control('reconcile', {
    id: job.id,
    attempt: lease.attempt,
    epoch: lease.epoch,
    outcome: 'failed',
    evidenceDigest: 'a'.repeat(64),
  });
  assert.equal(claim(next).id, 'waiting');
});

for (const phase of ['queued', 'launch', 'open', 'close'])
  test(
    'collection deadline during ' + phase + ' fences the next operation and suppresses late data',
    async (t) => {
      const { fleet, config, advance } = fixture(t);
      const deadline = start + 500;
      const queued = submitCollection(fleet, config, { ...collection, deadline });
      assert.equal(queued.deadline, deadline);
      assert.equal(
        Object.hasOwn(fleet.status(job.id, { includePrivate: true }).payload, 'deadline'),
        false,
      );
      const calls = [];
      function record(name) {
        calls.push(name);
        if (name === phase) advance(500);
      }
      const launch = async () => {
        record('launch');
        return {
          open: async () => record('open'),
          read: async () => {
            record('read');
            return { origin: config.origin, items: [{ role: 'heading', name: 'private' }] };
          },
          close: async () => record('close'),
        };
      };
      record('queued');
      const result = await workOnce(fleet, config, { capacity: 1, launch });
      assert.equal(result.worked, phase !== 'queued');
      const status = fleet.status(job.id, { includePrivate: true });
      assert.equal(status.state, ['queued', 'launch'].includes(phase) ? 'failed' : 'unknown');
      assert.equal(status.result, null);
      assert.equal((await workOnce(fleet, config, { capacity: 1, launch })).worked, false);
      assert.deepEqual(
        calls,
        {
          queued: ['queued'],
          launch: ['queued', 'launch', 'close'],
          open: ['queued', 'launch', 'open', 'close'],
          close: ['queued', 'launch', 'open', 'read', 'close'],
        }[phase],
      );
    },
  );
