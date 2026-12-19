import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedTelemetry } from '../src/resource-policy.js';
import { setImmediate as tick } from 'node:timers/promises';

test('telemetry is single-flight, expires and never blocks the caller', async () => {
  let now = 0,
    calls = 0,
    finish;
  const read = cachedTelemetry(
    () => {
      calls++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    { intervalMs: 10, maxAgeMs: 20, clock: () => now },
  );
  assert.equal(read(), undefined);
  await tick();
  for (let i = 0; i < 100; i++) assert.equal(read(), undefined);
  assert.equal(calls, 1);
  finish(5);
  await tick();
  assert.equal(read(), 5);
  now = 21;
  assert.equal(read(), undefined);
  await tick();
  assert.equal(calls, 2);
  finish(6);
  await tick();
  assert.equal(read(), 6);
});

test('failed telemetry discards old readings and permits later recovery', async () => {
  let now = 0,
    fail = false;
  const read = cachedTelemetry(
    () => {
      if (fail) throw Error('fixture');
      return 3;
    },
    { intervalMs: 10, maxAgeMs: 20, clock: () => now },
  );
  read();
  await tick();
  assert.equal(read(), 3);
  now = 10;
  fail = true;
  read();
  await tick();
  assert.equal(read(), undefined);
  now = 20;
  fail = false;
  read();
  await tick();
  assert.equal(read(), 3);
});

test('cold telemetry keeps admission available without the optional native helper', async () => {
  const { resourcePolicy } = await import('../src/resource-policy.js');
  const first = resourcePolicy();
  assert.equal(first.allowExpensive, true);
  assert(['balanced', 'conserve'].includes(first.mode));
});
