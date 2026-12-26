import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fleet } from '../src/platform/fleet.js';

const hash = 'a'.repeat(64);
const moduleURL = new URL('../src/platform/fleet.js', import.meta.url).href;
const source = `
import { Fleet } from ${JSON.stringify(moduleURL)};
const fleet = new Fleet(process.argv[1], 'contention', '${hash}');
process.send({ ready: true });
process.on('message', ({ operation, lease, id }) => {
  try {
    const result = operation === 'finish' ? fleet.finish(lease, 'succeeded', { value: id })
      : operation === 'cancel' ? fleet.control('cancel', { id })
      : operation === 'heartbeat' ? fleet.heartbeat(lease)
      : fleet.submit({ id, payload: { value: id } });
    process.send({ ok: true, result });
  } catch (error) { process.send({ ok: false, code: error.code }); }
});
`;

async function writer(t, dir) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, dir], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.on('data', (data) => {
    stderr += data;
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill('SIGKILL');
      await exit;
    }
  });
  const receive = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      return await Promise.race([
        once(child, 'message', { signal: controller.signal }).then(([value]) => value),
        once(child, 'exit', { signal: controller.signal }).then(() => {
          throw Error(stderr);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  assert.equal((await receive()).ready, true);
  return (message) => {
    const result = receive();
    child.send(message);
    return result;
  };
}

test('independent Fleet writers serialize cancellation, progress and completion without changing attempt identity', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-contention-'));
  const dir = join(root, 'queue');
  const fleet = Fleet.init(dir, 'contention', hash, { leaseMs: 30000 });
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  const writers = await Promise.all([writer(t, dir), writer(t, dir), writer(t, dir)]);
  const outcomes = { succeeded: 0, unknown: 0 };
  for (let round = 0; round < 24; round++) {
    const id = 'job' + round;
    const submissions = await Promise.all(
      writers.map((write) => write({ operation: 'submit', id })),
    );
    assert.ok(submissions.every((result) => result.ok));
    const lease = fleet.claim({ workerId: 'owner' });
    fleet.dispatched(lease);
    const messages = [
      { operation: 'finish', lease, id },
      { operation: 'cancel', id },
      { operation: 'heartbeat', lease },
    ];
    const receipts = await Promise.all(
      writers.map((write, index) => write(messages[(index + round) % 3])),
    );
    const finish = receipts[(3 - (round % 3)) % 3];
    const status = fleet.status(id, { includePrivate: true });
    assert.equal(status.attempt, lease.attempt);
    assert.equal(status.epoch, lease.epoch);
    assert.equal(status.state, finish.ok ? 'succeeded' : 'unknown');
    outcomes[status.state]++;
    if (!finish.ok) assert.equal(finish.code, 'STALE_LEASE');
    assert.deepEqual(status.result, finish.ok ? { value: id } : null);
    const timeline = fleet.timeline(id).map((event) => event.state);
    assert.deepEqual(timeline, ['queued', 'running', 'dispatched', status.state]);
    assert.throws(() => fleet.finish(lease, 'succeeded'), { code: 'STALE_LEASE' });
    if (status.state === 'unknown')
      fleet.control('reconcile', {
        id,
        attempt: lease.attempt,
        epoch: lease.epoch,
        outcome: 'failed',
        evidenceDigest: hash,
      });
    const reopened = new Fleet(dir, 'contention', hash);
    try {
      assert.deepEqual(reopened.status(id), fleet.status(id));
      assert.deepEqual(reopened.timeline(id), fleet.timeline(id));
    } finally {
      reopened.close();
    }
  }
  assert.equal(fleet.stats().activeCost, 0);
  t.diagnostic(JSON.stringify({ rounds: 24, independentWriters: 3, outcomes }));
});
