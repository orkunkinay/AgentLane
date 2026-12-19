import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, chmodSync } from 'node:fs';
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
test('expired predispatch claims recover; dispatched claims preserve uncertainty', async (t) => {
  const { fleet: f } = fixture(t, { leaseMs: 100 });
  f.submit({ id: 'a', payload: {} });
  let a = f.claim({ workerId: 'dead' });
  await new Promise((r) => setTimeout(r, 120));
  a = f.claim({ workerId: 'replacement' });
  assert.equal(a.id, 'a');
  f.dispatched(a);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(f.claim({ workerId: 'third' }), null);
  assert.equal(f.status('a').state, 'unknown');
  f.control('reconcile', { id: 'a', outcome: 'succeeded' });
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
