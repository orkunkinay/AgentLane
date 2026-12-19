import test from 'node:test';
import assert from 'node:assert/strict';
import { captureCapacity } from '../src/memory-budget.js';

test('capture capacity distinguishes cached files from exhaustion and overlapping page counts', () => {
  const report = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages speculative: 1024.
File-backed pages: 132096.
Pages inactive: 500000.
Pages occupied by compressor: 700000.
Swapouts: 100000.
Pages purgeable: 4.`;
  const free = 64 * 1024 ** 2;
  assert.equal(captureCapacity(free, 1, report), 4);
  assert.equal(captureCapacity(free, 2, report), 2);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '66560')), 1);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '66559')), 0);
  assert.equal(captureCapacity(free, 2, report.replace('132096', '1024')), 0);
  assert.equal(captureCapacity(free, 1, ''), 0);
  assert.equal(captureCapacity(10 * free, 4, report), 0);
  assert.equal(captureCapacity(10 * free, NaN, report), 0);
});

import { CaptureQueue, captureCost } from '../src/capture-queue.js';
import { setImmediate as tick } from 'node:timers/promises';

test('five consecutive pressure refusals resume automatically on the sixth sample', async () => {
  let calls = 0;
  const queue = new CaptureQueue(
    () => 0,
    async () => (++calls > 5 ? 1 : 0),
  );
  const start = performance.now();
  await new Promise((resolve, reject) => queue.enqueue({}, resolve, reject));
  assert.equal(calls, 6);
  assert(performance.now() - start >= 2000);
  assert.equal(queue.waiting.size, 0);
});

test('FIFO survives cancellation, a disconnected peer, failed admission and capacity changes', async () => {
  let capacity = 1,
    active = 0;
  const queue = new CaptureQueue(
    () => active,
    async () => capacity,
  );
  const order = [];
  const clients = Array.from({ length: 7 }, () => ({}));
  for (const [n, socket] of clients.entries()) {
    queue.enqueue(
      socket,
      () => {
        if (n === 3) throw Error('pause');
        order.push(n);
        active++;
      },
      (err) => {
        assert.equal(err.message, 'pause');
        order.push('failed');
      },
    );
  }
  queue.cancel(clients[1]);
  clients[2].destroyed = true;
  await tick();
  assert.deepEqual(order, [0]);
  active = 0;
  capacity = 2;
  queue.wake();
  await tick();
  assert.deepEqual(order, [0, 'failed', 4, 5]);
  active--;
  capacity = 1;
  queue.wake();
  await tick();
  assert.equal(queue.waiting.size, 1);
  active--;
  queue.wake();
  await tick();
  assert.deepEqual(order, [0, 'failed', 4, 5, 6]);
  assert.equal(queue.waiting.size, 0);
});

test('critical pressure expires before dispatch and does not strand future work', async () => {
  let pressure = 4;
  const queue = new CaptureQueue(
    () => 0,
    async () => captureCapacity(1e9, pressure, ''),
    50,
  );
  const error = await new Promise((resolve) => queue.enqueue({}, () => resolve(null), resolve));
  assert.equal(error.details.resource.waitExpired, true);
  assert.equal(error.details.mayHaveExecuted, false);
  pressure = 1;
  await new Promise((resolve, reject) => queue.enqueue({}, resolve, reject));
  assert.equal(queue.waiting.size, 0);
});

test('two structure reads share one slot without bypassing an older pixel request', async () => {
  let active = 0;
  const queue = new CaptureQueue(
    () => active,
    async () => 1,
  );
  const order = [];
  for (const op of ['structure', 'structure', 'screenshot', 'structure']) {
    const cost = captureCost(op);
    queue.enqueue(
      {},
      () => {
        active += cost;
        order.push(op);
      },
      assert.fail,
      cost,
    );
  }
  await tick();
  assert.deepEqual(order, ['structure', 'structure']);
  active -= 0.5;
  queue.wake();
  await tick();
  assert.equal(order.length, 2);
  active = 0;
  queue.wake();
  await tick();
  assert.equal(order[2], 'screenshot');
  active = 0;
  queue.wake();
  await tick();
  assert.equal(order[3], 'structure');
});

test('bounded downloads share observation capacity while ordinary input is never queued for memory', () => {
  assert.equal(captureCost('downloadText'), 0.5);
  assert.equal(captureCost('downloadBytes'), 0.5);
  for (const op of ['open', 'close', 'status', 'click', 'navigate', 'type', 'handoff'])
    assert.equal(captureCost(op), 0);
});

test('rejected and invalid capacity samples fail closed and recover without stranding FIFO', async () => {
  let samples = 0;
  const queue = new CaptureQueue(
    () => 0,
    async () => {
      if (++samples === 1) throw Error('sampler unavailable');
      return samples === 2 ? NaN : 1;
    },
  );
  await new Promise((resolve, reject) => queue.enqueue({}, resolve, reject));
  assert.equal(samples, 3);
  assert.equal(queue.stats().sampleFailures, 2);
  assert.equal(queue.stats().admitted, 1);
  assert.equal(queue.stats().waiting, 0);
});

test('cancellation during sampling preserves peer admission and exposes content-free counters', async () => {
  let finish;
  const queue = new CaptureQueue(
    () => 0,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const cancelled = {};
  queue.enqueue(cancelled, assert.fail, assert.fail);
  queue.cancel(cancelled);
  const done = new Promise((resolve, reject) => queue.enqueue({}, resolve, reject));
  finish(1);
  await done;
  assert.equal(queue.stats().cancelled, 1);
  assert.equal(queue.stats().admitted, 1);
  assert.equal(queue.stats().waiting, 0);
});
