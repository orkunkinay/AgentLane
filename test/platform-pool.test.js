import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPoolRunner } from '../src/platform/pool.js';
import { validateConfig, openFleet, pressureCapacity } from '../src/platform/worker.js';
import { cgroupPressure } from '../src/platform/pressure.js';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pool-test-'));
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'q'),
    capacity: 2,
    paths: ['/'],
  });
  const f = openFleet(config, { init: true });
  t.after(() => {
    f.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { f, config };
}
test('slots refill independently and cancellation drains all active attempts', async (t) => {
  const { f, config } = fixture(t);
  const abort = new AbortController();
  let issued = 0,
    active = 0,
    peak = 0;
  const order = [];
  const run = createPoolRunner(async (_, __, { signal }) => {
    const n = issued++;
    if (n >= 4) return { worked: false };
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => {
      const timer = setTimeout(done, n === 0 ? 150 : 10);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        r();
      }
      signal.addEventListener('abort', done, { once: true });
    });
    active--;
    order.push(n);
    return { worked: true, id: String(n), state: 'succeeded' };
  });
  await run(f, config, {
    signal: abort.signal,
    onEvent: (e) => {
      if (e.type === 'settled' && order.length === 4) abort.abort();
    },
  });
  assert.equal(active, 0);
  assert.equal(peak, 2);
  assert.deepEqual(order, [1, 2, 3, 0]);
});
test('gateway failure stops claims and waits for an active attempt to settle', async (t) => {
  const { f, config } = fixture(t);
  let started,
    active = 0,
    calls = 0,
    settled = false;
  const admitted = new Promise((r) => (started = r));
  const run = createPoolRunner(async (_, __, { signal }) => {
    active++;
    started();
    await new Promise((r) =>
      signal.addEventListener('abort', () => setTimeout(r, 25), { once: true }),
    );
    active--;
    settled = true;
    return { worked: true, id: 'one', state: 'unknown' };
  });
  await assert.rejects(
    run(f, config, {
      beforeClaim: async () => {
        if (++calls === 1) return;
        await admitted;
        throw Error('Gateway unavailable');
      },
    }),
    /Gateway unavailable/,
  );
  assert.equal(active, 0);
  assert(settled);
  assert.equal(calls, 2);
});
test('cgroup quota and local pressure override unrelated host load', () => {
  const GiB = 1024 ** 3;
  const files = {
    '/proc/self/cgroup': '0::/worker\n',
    '/proc/self/mountinfo': '35 24 0:30 / /sys/fs/cgroup rw - cgroup2 cgroup rw',
    '/sys/fs/cgroup/memory.max': 'max',
    '/sys/fs/cgroup/memory.current': '0',
    '/sys/fs/cgroup/cpu.max': 'max 100000',
    '/sys/fs/cgroup/worker/memory.max': String(GiB),
    '/sys/fs/cgroup/worker/memory.current': String(GiB / 4),
    '/sys/fs/cgroup/worker/cpu.max': '100000 100000',
    '/sys/fs/cgroup/worker/memory.pressure': 'some avg10=0.10 avg60=0.10 avg300=0.10 total=0',
    '/sys/fs/cgroup/worker/cpu.pressure': 'full avg10=0.10 avg60=0.10 avg300=0.10 total=0',
  };
  const read = (p) => {
    if (!(p in files)) throw Error('Absent');
    return files[p];
  };
  const sample = cgroupPressure({
    platform: 'linux',
    read,
    free: 32 * GiB,
    total: 64 * GiB,
    cpus: 32,
    load: 40,
  });
  assert.equal(sample.cpus, 1);
  assert.equal(sample.free, GiB * 0.75);
  assert.equal(sample.load, 0);
  assert.equal(pressureCapacity({ capacity: 8 }, sample), 1);
  files['/sys/fs/cgroup/worker/memory.pressure'] = 'some avg10=25.0 avg60=1 avg300=1 total=0';
  assert.equal(
    pressureCapacity(
      { capacity: 8 },
      cgroupPressure({
        platform: 'linux',
        read,
        free: 32 * GiB,
        total: 64 * GiB,
        cpus: 32,
        load: 40,
      }),
    ),
    0,
  );
});
test('shutdown settles dispatched leases as unknown without duplicate claims', async (t) => {
  const { f, config } = fixture(t);
  f.submit({ id: 'one', payload: {} });
  const abort = new AbortController();
  let attempts = 0;
  const run = createPoolRunner(async (fleet, _, { signal }) => {
    const lease = fleet.claim({ workerId: 'pool', capacity: 2 });
    if (!lease) return { worked: false };
    attempts++;
    fleet.dispatched(lease);
    setTimeout(() => abort.abort(), 25);
    await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
    fleet.finish(lease, 'unknown');
    return { worked: true, id: lease.id, state: 'unknown' };
  });
  await run(f, config, { signal: abort.signal });
  assert.equal(attempts, 1);
  assert.equal(f.status('one').state, 'unknown');
  assert.equal(f.timeline('one').filter((e) => e.state === 'dispatched').length, 1);
  assert.equal(f.claim({ workerId: 'later', capacity: 2 }), null);
});

test('cancellation drains the pool without waiting for an unresponsive event sink', async (t) => {
  const { f, config } = fixture(t);
  const controller = new AbortController();
  let release, entered;
  const callback = new Promise((_, reject) => {
    release = () => reject(Error('Late sink failure'));
  });
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let executions = 0;
  const run = createPoolRunner(async () => {
    executions++;
    return { worked: false };
  });
  let settled = false;
  const pending = run(f, config, {
    signal: controller.signal,
    onEvent: () => {
      entered();
      return callback;
    },
  }).then((result) => {
    settled = true;
    return result;
  });
  await started;
  controller.abort();
  try {
    await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 100))]);
    assert.equal(settled, true, 'event sink must not delay cancellation');
    assert.equal(executions, config.capacity);
  } finally {
    release();
    await pending;
  }
});

test('an event sink failure still stops pool admission before cancellation', async (t) => {
  const { f, config } = fixture(t);
  let calls = 0;
  const run = createPoolRunner(async () => {
    calls++;
    return { worked: false };
  });
  await assert.rejects(
    run(f, config, {
      onEvent: async () => {
        throw Error('Event sink failed');
      },
    }),
    /Event sink failed/,
  );
  assert.equal(calls, config.capacity);
});
