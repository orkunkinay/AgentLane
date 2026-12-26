import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Fleet } from '../src/platform/fleet.js';
const hash = 'a'.repeat(64);
function fixture(t, options) {
  const root = mkdtempSync(join(tmpdir(), 'fleet-test-'));
  const dir = join(root, 'queue');
  const fleet = Fleet.init(dir, 'tenant', hash, options);
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { fleet, dir };
}
test('atomic dependencies, capacity, resource exclusion, private metadata and idempotency', (t) => {
  const { fleet: f } = fixture(t);
  f.submit({ id: 'a', payload: { secret: 'private' }, resources: ['site'] });
  f.submit({ id: 'b', payload: {}, resources: ['site'] });
  f.submit({ id: 'c', payload: {}, dependencies: ['a'] });
  assert.equal(
    f.submit({ id: 'a', payload: { secret: 'private' }, resources: ['site'] }).state,
    'queued',
  );
  assert.throws(() => f.submit({ id: 'a', payload: {} }), /ID_CONFLICT/);
  const a = f.claim({ workerId: 'w', capacity: 2 });
  assert.equal(a.id, 'a');
  assert.equal(f.claim({ workerId: 'w2', capacity: 2 }), null);
  assert(!JSON.stringify(f.stats()).includes('private'));
  assert(!('payload' in f.status('a')));
  f.dispatched(a);
  f.finish(a, 'succeeded', { secret: 'result' });
  assert.equal(f.claim({ workerId: 'w', capacity: 2 }).id, 'b');
  assert.equal(f.claim({ workerId: 'w2', capacity: 2 }).id, 'c');
  assert.equal(f.claim({ workerId: 'w3', capacity: 2 }), null);
  assert.throws(() => f.heartbeat(a), /STALE_LEASE/);
});
test('expired predispatch claims recover; dispatched claims preserve uncertainty', (t) => {
  let now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  const { fleet: f } = fixture(t, { leaseMs: 100 });
  f.submit({ id: 'a', payload: {} });
  const first = f.claim({ workerId: 'dead' });
  now += 99;
  assert.equal(f.claim({ workerId: 'early' }), null);
  now++;
  assert.throws(() => f.dispatched(first), /STALE_LEASE/);
  const replacement = f.claim({ workerId: 'replacement' });
  assert.equal(replacement.id, 'a');
  assert.notEqual(replacement.attempt, first.attempt);
  assert.equal(replacement.deadline, first.deadline);
  now += 99;
  f.dispatched(replacement);
  now++;
  assert.throws(() => f.finish(replacement, 'succeeded'), /STALE_LEASE/);
  assert.equal(f.claim({ workerId: 'third' }), null);
  assert.equal(f.status('a').state, 'unknown');
  assert.equal(f.status('a').attempt, replacement.attempt);
  assert.equal(f.timeline('a').filter((event) => event.state === 'dispatched').length, 1);
  f.control('reconcile', {
    id: 'a',
    outcome: 'succeeded',
    attempt: f.status('a').attempt,
    epoch: f.status('a').epoch,
    evidenceDigest: 'e'.repeat(64),
  });
  assert.equal(f.status('a').state, 'succeeded');
});
test('pause cancels old authority and revoke is permanent', (t) => {
  const { fleet: f } = fixture(t);
  f.submit({ id: 'a', payload: {} });
  const a = f.claim({ workerId: 'w' });
  f.dispatched(a);
  f.control('pause');
  assert.throws(() => f.finish(a, 'succeeded'), /STALE_LEASE/);
  assert.equal(f.claim({ workerId: 'w' }), null);
  f.control('resume');
  assert.equal(f.claim({ workerId: 'blocked' }), null);
  f.control('reconcile', {
    id: 'a',
    outcome: 'succeeded',
    attempt: f.status('a').attempt,
    epoch: f.status('a').epoch,
    evidenceDigest: 'e'.repeat(64),
  });
  f.submit({ id: 'b', payload: {} });
  const b = f.claim({ workerId: 'w' });
  f.control('cancel', { id: b.id });
  assert.throws(() => f.dispatched(b), /STALE_LEASE/);
  f.control('revoke');
  assert.throws(() => f.control('resume'), /REVOKED/);
  assert.throws(() => f.submit({ id: 'c', payload: {} }), /REVOKED/);
});
test('filesystem grants fail closed and history bounded', (t) => {
  const { fleet: f, dir } = fixture(t, { maxJobs: 1 });
  assert.throws(() => new Fleet(dir, 'other', hash), /GRANT_MISMATCH/);
  f.submit({ id: 'a', payload: {} });
  assert.throws(() => f.submit({ id: 'b', payload: {} }), /QUEUE_FULL/);
  chmodSync(dir, 0o755);
  assert.throws(() => new Fleet(dir, 'tenant', hash), /PRIVATE_PATH/);
  chmodSync(dir, 0o700);
});
test('multiple processes claim without duplicate jobs', async (t) => {
  const { fleet: f, dir } = fixture(t);
  for (let i = 0; i < 30; i++) f.submit({ id: `j${i}`, payload: {} });
  const module = new URL('../src/platform/fleet.js', import.meta.url).href;
  const run = (n) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {Fleet} from ${JSON.stringify(module)};const f=new Fleet(${JSON.stringify(dir)},'tenant','${hash}');let j;while(j=f.claim({workerId:'w${n}',capacity:4})){f.dispatched(j);f.finish(j,'succeeded');}f.close();`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let err = '';
      child.stderr.on('data', (b) => (err += b));
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(Error(err))));
    });
  await Promise.all([run(1), run(2), run(3), run(4)]);
  assert.equal(f.stats().states.succeeded, 30);
  for (let i = 0; i < 30; i++)
    assert.equal(f.timeline(`j${i}`).filter((e) => e.state === 'dispatched').length, 1);
});
test('killed subprocess claims recover only before dispatch', async (t) => {
  const { fleet: f, dir } = fixture(t, { leaseMs: 5000 });
  const module = new URL('../src/platform/fleet.js', import.meta.url).href;
  const effects = join(dir, 'fixture-effects');
  const receipts = [];
  async function killAfterClaim(id, dispatch) {
    f.submit({ id, payload: {} });
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {Fleet} from ${JSON.stringify(module)};const f=new Fleet(${JSON.stringify(dir)},'tenant','${hash}');const j=f.claim({workerId:'killed'});${dispatch ? `f.dispatched(j); const {appendFileSync}=await import('node:fs');appendFileSync(${JSON.stringify(effects)},j.attempt+'\\n');` : ''}console.log(JSON.stringify({id:j.id,attempt:j.attempt,epoch:j.epoch}));setInterval(()=>{},1000);`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stderr = '',
        stdout = '';
      const watchdog = setTimeout(() => {
        child.kill('SIGKILL');
        reject(Error('Child readiness timeout'));
      }, 15000);
      child.stderr.on('data', (data) => (stderr = (stderr + data).slice(-4096)));
      child.on('error', (error) => {
        clearTimeout(watchdog);
        reject(error);
      });
      child.stdout.on('data', (data) => {
        stdout += data;
        if (!stdout.includes('\n')) return;
        try {
          receipts.push(JSON.parse(stdout.split('\n')[0]));
          child.kill('SIGKILL');
        } catch (error) {
          child.kill('SIGKILL');
          reject(error);
        }
      });
      child.on('exit', (code, signal) => {
        clearTimeout(watchdog);
        signal === 'SIGKILL' && receipts.at(-1)?.id === id
          ? resolve()
          : reject(Error(`Child exit code=${code} signal=${signal} fixture diagnostic=${stderr}`));
      });
    });
    const expiry = f.db.prepare('SELECT expires FROM jobs WHERE id=?').get(id).expires;
    await new Promise((r) => setTimeout(r, Math.max(0, expiry - Date.now()) + 50));
  }
  await killAfterClaim('before', false);
  const lease = f.claim({ workerId: 'replacement' });
  assert.equal(lease.id, 'before');
  f.finish(lease, 'succeeded');
  await killAfterClaim('after', true);
  assert.equal(f.claim({ workerId: 'replacement' }), null);
  assert.equal(f.status('after').state, 'unknown');
  assert.equal(receipts[0].id, 'before');
  assert.notEqual(receipts[0].attempt, lease.attempt);
  assert.equal(receipts[1].attempt, f.status('after').attempt);
  assert.equal(receipts[1].epoch, f.status('after').epoch);
  for (let i = 0; i < 3; i++) assert.equal(f.claim({ workerId: 'retry' }), null);
  assert.equal(readFileSync(effects, 'utf8').split('\\n').filter(Boolean).length, 1);
  assert.equal(f.timeline('after').filter((e) => e.state === 'dispatched').length, 1);
});
test('bounded priority offset admits older work and cleanup preserves dependencies', (t) => {
  const { fleet: f } = fixture(t);
  f.submit({ id: 'old', payload: {}, priority: -5 });
  f.db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now() - 400000, 'old');
  for (let i = 0; i < 100; i++) f.submit({ id: `high${i}`, payload: {}, priority: 5 });
  const lease = f.claim({ workerId: 'w' });
  assert.equal(lease.id, 'old');
  f.finish(lease, 'succeeded');
  f.submit({ id: 'dependent', payload: {}, dependencies: ['old'] });
  assert.equal(f.cleanup({ before: Date.now() }).removed, 0);
  assert.equal(f.status('old').state, 'succeeded');
});
test('queue capacity cannot be widened and reconciliation binds exact attempt and epoch', (t) => {
  const { fleet: f } = fixture(t, { capacity: 1 });
  f.submit({ id: 'a', payload: { private: 'value' } });
  f.submit({ id: 'b', payload: {} });
  const a = f.claim({ workerId: 'w', capacity: 1024 });
  assert.equal(f.claim({ workerId: 'other', capacity: 1024 }), null);
  f.dispatched(a);
  f.control('cancel', { id: 'a' });
  const receipt = {
    id: 'a',
    outcome: 'succeeded',
    attempt: a.attempt,
    epoch: a.epoch,
    evidenceDigest: 'e'.repeat(64),
  };
  assert.throws(
    () => f.control('reconcile', { ...receipt, attempt: 'wrong' }),
    /INVALID_RECONCILIATION/,
  );
  assert.throws(
    () => f.control('reconcile', { ...receipt, epoch: a.epoch + 1 }),
    /INVALID_RECONCILIATION/,
  );
  assert.throws(
    () => f.control('reconcile', { id: 'a', outcome: 'succeeded' }),
    /INVALID_RECONCILIATION/,
  );
  f.control('reconcile', receipt);
  assert.equal(f.status('a').evidence, 'e'.repeat(64));
  assert.equal(f.dispose({ id: 'a' }).disposed, 1);
  assert.equal(f.status('a', { includePrivate: true }).payload, null);
  assert.equal(f.submit({ id: 'a', payload: { private: 'value' } }).state, 'succeeded');
});

test('operator decisions reject ignored filters, truthy private flags and implicit cleanup', (t) => {
  const { fleet: f } = fixture(t);
  f.submit({ id: 'done', payload: { value: 'PRIVATE_MARKER' } });
  const lease = f.claim({ workerId: 'one' });
  f.dispatched(lease);
  f.finish(lease, 'succeeded', { value: 'PRIVATE_RESULT' });
  const before = Date.now();
  const baseline = f.stats();
  let getterCalls = 0;
  const inherited = Object.create({ includePrivate: true });
  for (const options of [
    { includePrivate: 'false' },
    { includePrivate: 1 },
    { includePrivate: null },
    { private: true },
    inherited,
    {
      get includePrivate() {
        getterCalls++;
        return true;
      },
    },
  ])
    assert.throws(() => f.status('done', options), /INVALID_STATUS/);
  assert.equal(getterCalls, 0);
  assert(!JSON.stringify(f.status('done')).includes('PRIVATE'));
  for (const action of ['pause', 'resume', 'revoke'])
    assert.throws(() => f.control(action, { id: 'done' }), /INVALID_CONTROL/);
  assert.throws(() => f.control('cancel', { id: 'done', dryRun: true }), /INVALID_CONTROL/);
  for (const bad of [
    () => f.cleanup(),
    () => f.cleanup({}),
    () => f.cleanup({ id: 'done', before }),
    () => f.cleanup({ before: -1 }),
    () => f.dispose({}),
    () => f.dispose({ id: 'done', before }),
    () => f.dispose({ id: undefined, before }),
    () => f.dispose({ before: -1 }),
    () => f.purge({ before, dryRun: true }),
    () => f.purge({ before, auditBefore: -1 }),
    () => f.purge({ beforeMs: before }),
  ])
    assert.throws(bad, /INVALID_RETENTION/);
  assert.deepEqual(f.stats(), baseline);
  assert.equal(f.retentionStatus().lastPurge, null);
  assert.equal(f.status('done', { includePrivate: true }).result.value, 'PRIVATE_RESULT');
});
test('a mistyped or extended review cannot settle an unknown attempt', (t) => {
  const { fleet: f } = fixture(t);
  f.submit({ id: 'job', payload: {} });
  const lease = f.claim({ workerId: 'one' });
  f.dispatched(lease);
  f.control('cancel', { id: 'job' });
  const review = {
    id: 'job',
    attempt: lease.attempt,
    epoch: lease.epoch,
    outcome: 'failed',
    evidenceDigest: 'a'.repeat(64),
  };
  assert.throws(
    () => f.control('reconcile', { ...review, followUp: 'repeat' }),
    /INVALID_RECONCILIATION/,
  );
  assert.equal(f.status('job').state, 'unknown');
  f.control('reconcile', review);
  assert.equal(f.status('job').state, 'failed');
});

test('bounded timeline retains the latest recovery and terminal evidence in chronological order', (t) => {
  const { fleet } = fixture(t, { leaseMs: 100 });
  let now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  fleet.submit({ id: 'repeated', payload: {}, timeoutMs: 60000 });
  for (let round = 0; round < 140; round++) {
    assert.ok(fleet.claim({ workerId: 'worker' }));
    now += 101;
  }
  const lease = fleet.claim({ workerId: 'final' });
  fleet.dispatched(lease);
  fleet.finish(lease, 'succeeded');
  const timeline = fleet.timeline('repeated');
  assert.equal(timeline.length, 256);
  assert.equal(timeline.at(-1).state, 'succeeded');
  assert.equal(timeline.at(-2).state, 'dispatched');
  assert.ok(
    timeline.every((event, index) => index === 0 || event.time >= timeline[index - 1].time),
  );
});
