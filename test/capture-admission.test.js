import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { CoordinationError } from '../extension/errors.js';
import { CaptureQueue } from '../src/capture-queue.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionFirewall } from '../src/attention-firewall.js';

function refill(scope = 'owner', retryAfterMs = 150) {
  const error = new CoordinationError('RESOURCE_BUSY', 'test allowance', { retrySafe: true });
  error.details.resource = { scope, retryAfterMs };
  return error;
}
function fixture(t, deadline) {
  const events = [],
    errors = [];
  let now = 0,
    capacity = 2,
    active = 0;
  const queue = new CaptureQueue(
    () => active,
    async () => capacity,
    deadline,
    () => now,
  );
  t.after(() => {
    for (const socket of queue.waiting.keys()) queue.cancel(socket);
  });
  return {
    queue,
    clock: () => now,
    events,
    errors,
    capacity(n) {
      capacity = n;
    },
    release() {
      active = 0;
    },
    enroll(name, admit, cost = 1) {
      const socket = {};
      queue.enqueue(
        socket,
        () => {
          events.push(name);
          active += cost;
        },
        (error) => errors.push(error),
        cost,
        admit,
      );
      return socket;
    },
    async advance(ms = 0) {
      now += ms;
      queue.wake();
      await tick();
    },
  };
}

test('a rate-limited owner keeps its place while an eligible peer can use idle capacity', async (t) => {
  const h = fixture(t);
  let admissions = 0;
  h.enroll('first', () => {
    if (++admissions === 1) throw refill();
  });
  h.enroll('second');
  await h.advance();
  assert.deepEqual(h.events, ['second']);
  assert.equal(h.queue.stats().activeWeight, 1);
  assert.equal(h.queue.stats().waiting, 1);
  await h.advance(149);
  assert.equal(admissions, 1);
  h.enroll('third');
  await h.advance(1);
  assert.deepEqual(h.events, ['second', 'first']);
  h.release();
  await h.advance();
  assert.deepEqual(h.events, ['second', 'first', 'third']);
  assert.equal(admissions, 2);
  assert.equal(h.queue.stats().rateDeferrals, 1);
  assert.equal(h.queue.stats().maxWaitMs, 150);
  assert.deepEqual(h.errors, []);
});
test('a shared shortage protects FIFO, and a refill cannot bypass a fresh memory check', async (t) => {
  const h = fixture(t);
  let calls = 0;
  h.enroll('image', () => {
    if (++calls === 1) throw refill('shared');
  });
  h.enroll('read', undefined, 0.5);
  await h.advance();
  await h.advance(80);
  assert.deepEqual(h.events, []);
  h.capacity(0.5);
  await h.advance(70);
  assert.equal(calls, 1);
  assert.deepEqual(h.events, []);
  h.capacity(2);
  await h.advance();
  assert.deepEqual(h.events, ['image', 'read']);
  assert.deepEqual(h.errors, []);
});
test('pause or grant revocation during a refill fails before dispatch and releases the next owner', async (t) => {
  for (const code of ['OPERATION_CANCELLED', 'GRANT_REVOKED']) {
    const h = fixture(t);
    let checks = 0;
    h.enroll('protected', () => {
      if (++checks === 1) throw refill('shared');
      throw new CoordinationError(code, 'revoked');
    });
    h.enroll('independent');
    await h.advance();
    assert.deepEqual(h.events, []);
    await h.advance(150);
    assert.deepEqual(h.events, ['independent']);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0].details.code, code);
    assert.equal(h.errors[0].details.mayHaveExecuted, false);
    assert.equal(h.queue.stats().admitted, 1);
  }
});
test('cancellation and disconnection discard suspended admission without consuming capacity', async (t) => {
  const h = fixture(t);
  const cancelled = h.enroll('cancelled', () => {
    throw refill();
  });
  const disconnected = h.enroll('disconnected', () => {
    throw refill();
  });
  await h.advance();
  assert.equal(h.queue.stats().rateDeferrals, 2);
  h.queue.cancel(cancelled);
  disconnected.destroyed = true;
  h.enroll('independent');
  await h.advance(160);
  assert.deepEqual(h.events, ['independent']);
  assert.equal(h.queue.stats().waiting, 0);
  assert.equal(h.queue.stats().cancelled, 1);
  assert.deepEqual(h.errors, []);
});
test('repeated deferrals never extend the first rate deadline or the original memory deadline', async (t) => {
  for (const [maxWait, bound] of [
    [12000, 1750],
    [500, 500],
  ]) {
    const h = fixture(t, maxWait);
    h.enroll('wait', () => {
      throw refill('owner', 100);
    });
    await h.advance();
    await h.advance(bound - 1);
    assert.equal(h.queue.stats().rateDeferrals, 2);
    await h.advance(1);
    assert.equal(h.queue.stats().rateExpired, 1);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0].details.resource.waitExpired, true);
    assert.equal(h.errors[0].details.mayHaveExecuted, false);
    assert.equal(h.queue.stats().waiting, 0);
    assert.deepEqual(h.events, []);
  }
});
test('admission ignores untrusted or ambiguous errors, and dispatch is never repeated', async (t) => {
  const h = fixture(t);
  const failures = [
    Object.assign(Error('foreign'), { details: refill().details }),
    refill('global'),
    refill('owner', -1),
    refill('owner', NaN),
    refill('shared', 0),
    new CoordinationError('RESOURCE_BUSY', 'no estimate'),
    new CoordinationError('OPERATION_OUTCOME_UNKNOWN', 'uncertain'),
    refill(),
    refill(),
    refill(),
  ];
  failures.at(-1).details.mayHaveExecuted = true;
  failures.at(-2).details.retrySafe = false;
  failures.at(-3).details.resource.waitExpired = true;
  for (const error of failures)
    h.enroll('blocked', () => {
      throw error;
    });
  let attempts = 0;
  h.queue.enqueue(
    {},
    () => {
      attempts++;
      throw refill('shared');
    },
    (error) => h.errors.push(error),
    1,
    () => {},
  );
  await h.advance();
  await h.advance(5000);
  assert.deepEqual(h.events, []);
  assert.equal(h.queue.stats().rateDeferrals, 0);
  assert.equal(h.queue.stats().waiting, 0);
  assert.equal(h.errors.length, failures.length + 1);
  assert.deepEqual(h.errors.slice(0, -1), failures);
  assert.equal(attempts, 1);
});

test('admission reports only the wait and refill count for this request', async () => {
  let now = 10,
    limited = true;
  const queue = new CaptureQueue(
    () => 0,
    async () => 2,
    500,
    () => now,
  );
  const admissions = [];
  queue.enqueue(
    { private: true },
    (stats) => admissions.push(stats),
    assert.fail,
    1,
    () => {
      if (limited) throw refill('owner', 100);
    },
  );
  queue.enqueue({}, (stats) => admissions.push(stats), assert.fail);
  await tick();
  limited = false;
  now += 101;
  queue.wake();
  await tick();
  assert.deepEqual(admissions, [
    { queueMs: 0, rateDeferrals: 0 },
    { queueMs: 101, rateDeferrals: 1 },
  ]);
  assert.equal(queue.stats().waiting, 0);
});

test('a final policy read that finishes after the deadline cannot reach dispatch', async () => {
  let now = 0;
  const queue = new CaptureQueue(
    () => 0,
    async () => 2,
    500,
    () => now,
  );
  const refusal = await new Promise((resolve) =>
    queue.enqueue({}, assert.fail, resolve, 1, () => {
      now += 500;
    }),
  );
  assert.equal(refusal.details.resource.waitExpired, true);
  assert.equal(refusal.details.mayHaveExecuted, false);
  assert.equal(queue.stats().admitted, 0);
});

test('a slower owner refill does not block another capture after shared credits return', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-dual-refill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const unitsPerSecond of [12, 40]) {
    for (const visualFrame of [false, true]) {
      const h = fixture(t);
      const gate = new AttentionFirewall('browser', {
        directory,
        clock: h.clock,
        free: () => 1e9,
        policy: () => ({ unitsPerSecond, allowExpensive: true }),
      });
      const busy = {},
        peer = {};
      // A standalone owner can spend the entire shared burst. Once a peer
      // joins it must refill its own allowance at half the aggregate rate.
      for (let i = 0; i < 24; i++) gate.require('structure', { owner: busy });
      const op = visualFrame ? 'screenshot' : 'structure';
      const admit = (owner) => () =>
        gate.require(op, { owner, visualFrame, captureReserved: true, competing: true });
      h.enroll('busy', admit(busy));
      h.enroll('peer', admit(peer));
      await h.advance();
      const sharedMs = Math.ceil((1000 * (visualFrame ? 3 : 2)) / unitsPerSecond);
      const ownerMs = Math.ceil((2000 * (visualFrame ? 3 : 2)) / unitsPerSecond);
      await h.advance(sharedMs - 1);
      assert.deepEqual(h.events, []);
      await h.advance(1);
      assert.deepEqual(h.events, ['peer']);
      await h.advance(ownerMs - sharedMs - 1);
      assert.deepEqual(h.events, ['peer']);
      await h.advance(1);
      assert.deepEqual(h.events, ['peer', 'busy']);
      assert.deepEqual(h.errors, []);
      assert.equal(h.queue.stats().admitted, 2);
      assert.equal(h.queue.stats().waiting, 0);
      if (!visualFrame)
        assert.throws(
          () => gate.require('click', { owner: peer, competing: true }),
          (error) => error.details?.resource?.scope === 'shared',
        );
    }
  }
});

test('refill-only wakeups skip host sampling until a request is eligible for a fresh check', async (t) => {
  for (const scope of ['shared', 'owner']) {
    const h = fixture(t);
    let samples = 0,
      admission = 0;
    h.queue.sample = async () => (++samples === 2 ? 0 : 2);
    h.enroll('waiting', () => {
      if (++admission === 1) throw refill(scope, 500);
    });
    await h.advance();
    for (let i = 0; i < 9; i++) await h.advance(50);
    assert.equal(samples, 1);
    assert.deepEqual(h.events, []);
    await h.advance(50);
    assert.equal(samples, 2);
    assert.equal(admission, 1);
    assert.deepEqual(h.events, []);
    await h.advance();
    assert.equal(samples, 3);
    assert.equal(admission, 2);
    assert.deepEqual(h.events, ['waiting']);
  }
});

test('cancelling a shared wait immediately rechecks the next owner', async (t) => {
  const h = fixture(t);
  let samples = 0;
  h.queue.sample = async () => {
    samples++;
    return 2;
  };
  const busy = h.enroll('busy', () => {
    throw refill('shared', 500);
  });
  h.enroll('peer');
  await h.advance();
  assert.deepEqual(h.events, []);
  h.queue.cancel(busy);
  await tick();
  assert.deepEqual(h.events, ['peer']);
  assert.equal(samples, 2);
});

test('new arrivals can wake a queue of private waits but cannot bypass a shared wait', async (t) => {
  const h = fixture(t);
  let samples = 0;
  h.queue.sample = async () => {
    samples++;
    return 2;
  };
  h.enroll('private', () => {
    throw refill('owner', 500);
  });
  await h.advance();
  h.enroll('shared', () => {
    throw refill('shared', 400);
  });
  await tick();
  assert.equal(samples, 2);
  h.enroll('peer');
  await h.advance(100);
  assert.equal(samples, 2);
  assert.deepEqual(h.events, []);
});
