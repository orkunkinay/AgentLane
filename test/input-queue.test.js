import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CoordinationError } from '../extension/errors.js';
import { inputQueue } from '../experiments/benchmark/input-queue.mjs';

function refill(ms) {
  const error = new CoordinationError('RESOURCE_BUSY', 'Limited', { retrySafe: true });
  error.details.resource = { scope: 'shared', retryAfterMs: ms };
  return error;
}

function fixture() {
  let now = 0;
  let scheduled;
  let suspended = false;
  let generation = 0;
  const events = [];
  const queue = inputQueue({
    record: (event) => events.push(event),
    paused: () => suspended,
    pauseGeneration: () => generation,
    clock: () => now,
    schedule: (callback, duration) => {
      scheduled = { callback, due: now + duration };
      return scheduled;
    },
    unschedule: () => {
      scheduled = undefined;
    },
  });
  return {
    queue,
    events,
    suspend: () => (suspended = true),
    advancePause: () => generation++,
    jump(to) {
      now = to;
      if (scheduled?.due <= now) scheduled.callback();
    },
  };
}

test('queued shared refusals preserve order and dispatch a successful request once', () => {
  const { queue, events, jump } = fixture();
  const order = [];
  let attempts = 0;
  assert(
    queue.add('first', {
      error: refill(20),
      dispatch() {
        if (++attempts === 1) throw refill(30);
        order.push('first');
      },
      reject: assert.fail,
    }),
  );
  assert(
    queue.add('second', {
      error: refill(10),
      dispatch: () => order.push('second'),
      reject: assert.fail,
    }),
  );
  jump(10);
  assert.deepEqual(order, []);
  jump(20);
  assert.equal(attempts, 1);
  jump(50);
  jump(200);
  assert.deepEqual(order, ['first', 'second']);
  assert.equal(attempts, 2);
  assert.deepEqual(events, ['inputQueued', 'inputQueued', 'inputAdmitted', 'inputAdmitted']);
});

test('an observed pause generation cancels old work after resume and preserves fresh work', () => {
  const { queue, events, advancePause, jump } = fixture();
  const rejected = [];
  assert(
    queue.add('old', {
      error: refill(100),
      dispatch: assert.fail,
      reject: (error) => rejected.push(error.details),
    }),
  );
  advancePause();
  queue.syncPause();
  assert.deepEqual(
    rejected.map(({ code, mayHaveExecuted }) => [code, mayHaveExecuted]),
    [['OPERATION_CANCELLED', false]],
  );
  let dispatches = 0;
  assert(
    queue.add('fresh', {
      error: refill(100),
      dispatch: () => dispatches++,
      reject: assert.fail,
    }),
  );
  jump(100);
  assert.equal(dispatches, 1);
  assert.deepEqual(events, ['inputQueued', 'inputPauseGeneration', 'inputQueued', 'inputAdmitted']);
});

test('paused, invalidated, disconnected, and expired entries stay pre-dispatch', () => {
  const { queue, events, suspend, jump } = fixture();
  const rejected = [];
  const add = (owner, frame) =>
    queue.add(owner, {
      frame,
      session: owner,
      error: refill(100),
      dispatch: assert.fail,
      reject: (error) => rejected.push(error.details),
    });
  assert(add('old', 'frame'));
  assert(add('gone', 'frame'));
  assert(add('waiting', 'frame'));
  queue.invalidate('old', 'different');
  queue.invalidate('old', 'frame');
  queue.disconnect('gone');
  suspend();
  jump(100);
  assert.deepEqual(
    rejected.map((e) => [e.code, e.mayHaveExecuted]),
    [
      ['OBSERVATION_REQUIRED', false],
      ['OPERATION_CANCELLED', false],
    ],
  );
  assert.deepEqual(events.slice(-3), ['inputStale', 'inputDisconnected', 'inputPaused']);

  const expiry = fixture();
  assert(
    expiry.queue.add('late', {
      error: refill(100),
      dispatch: assert.fail,
      reject: (error) => rejected.push(error.details),
    }),
  );
  expiry.jump(500);
  assert.equal(expiry.events.at(-1), 'inputExpired');
  assert.equal(rejected.at(-1).mayHaveExecuted, false);
});

test('queue capacity and shared-refusal scope remain bounded', () => {
  const { queue } = fixture();
  const request = { error: refill(20), dispatch: assert.fail, reject: assert.fail };
  const ownerLimited = refill(20);
  ownerLimited.details.resource.scope = 'owner';
  const uncertain = refill(20);
  uncertain.details.mayHaveExecuted = true;
  assert(!queue.add('owner-limit', { ...request, error: ownerLimited }));
  assert(!queue.add('uncertain', { ...request, error: uncertain }));
  assert(!queue.add('slow', { ...request, error: refill(500) }));
  for (let i = 0; i < 8; i++) assert(queue.add(i, request));
  assert(!queue.add(0, request));
  assert(!queue.add('overflow', request));
});
