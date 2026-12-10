import assert from 'node:assert/strict';
import test from 'node:test';
import { admissionPacer } from '../experiments/benchmark/admission.mjs';

test('a smaller initial burst waits for the same rate of refill', async () => {
  let clock = 0;
  const pacer = admissionPacer({
    conserve: true,
    capacity: 3,
    signal: new AbortController().signal,
    clock: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
  });
  await pacer.reserve(3);
  assert.equal(clock, 0);
  await pacer.reserve(1);
  assert.equal(clock, 84);
});

test('fixture pacing keeps a fresh observation and its intended input together', async () => {
  const abort = new AbortController();
  let clock = 0;
  const pacer = admissionPacer({
    conserve: true,
    signal: abort.signal,
    clock: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
  });
  const refused = Object.assign(Error('budget'), {
    code: 'RESOURCE_BUSY',
    retrySafe: true,
    mayHaveExecuted: false,
    resource: { scope: 'shared', mode: 'conserve', retryAfterMs: 100 },
  });
  let calls = 0;
  const frame = await pacer.observe(() => {
    if (++calls === 1) throw refused;
    return { frame: 'fresh' };
  }, 3);
  assert.deepEqual(frame, { frame: 'fresh' });
  assert.equal(calls, 2);
  assert.equal(clock, 250);
  assert.deepEqual(pacer.stats(), {
    pacedWaits: 1,
    pacedMs: 150,
    observationRefusals: 1,
    observationRetries: 1,
  });

  const uncertain = Object.assign(Error('unknown'), { ...refused, mayHaveExecuted: true });
  await assert.rejects(
    pacer.observe(() => {
      calls++;
      throw uncertain;
    }, 2),
    (error) => error === uncertain,
  );
  assert.equal(calls, 3);
  abort.abort();
  await assert.rejects(pacer.reserve(1), /aborted/i);
});
