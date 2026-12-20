import test from 'node:test';
import assert from 'node:assert/strict';
// Pure state/ledger checks only. Importing this file cannot launch the container fixture.
import { nextRestartStage, effectCounts } from '../deploy/worker/restart-fixture.mjs';
const base = { format: 'private-recovery-v1', startedAt: 1 };
test('restart stages require exact retained planned interruption evidence', () => {
  assert.equal(nextRestartStage(null), 1);
  assert.equal(
    nextRestartStage({
      ...base,
      phase: 'pre-dispatch-interrupted',
      boot: 1,
      first: { attempt: 'one', epoch: 0, dispatched: 0 },
    }),
    2,
  );
  assert.equal(
    nextRestartStage({
      ...base,
      phase: 'dispatched-interrupted',
      boot: 2,
      second: { attempt: 'two', epoch: 0, dispatched: 1 },
    }),
    3,
  );
});
test('failed completed partial and foreign stages are permanently fenced', () => {
  for (const phase of [
    'failed',
    'complete',
    'initializing',
    'safe-running',
    'uncertain-running',
    'independent-running',
    'recovering-dispatched',
  ])
    assert.throws(() => nextRestartStage({ ...base, phase, boot: 1 }));
  assert.throws(() =>
    nextRestartStage({
      ...base,
      phase: 'pre-dispatch-interrupted',
      boot: 2,
      first: { attempt: 'one', epoch: 0, dispatched: 0 },
    }),
  );
  assert.throws(() =>
    nextRestartStage({
      ...base,
      phase: 'dispatched-interrupted',
      boot: 2,
      second: { attempt: 'two', epoch: 0, dispatched: 0 },
    }),
  );
  assert.throws(() =>
    nextRestartStage({
      ...base,
      format: 'foreign',
      phase: 'pre-dispatch-interrupted',
      boot: 1,
      first: { attempt: 'one', epoch: 0, dispatched: 0 },
    }),
  );
});
test('ledger counts exact application effects and rejects duplicates or malformed entries', () => {
  const effect = (job) => ({ kind: 'effect', job, attempt: 'known', epoch: 0 });
  assert.deepEqual(effectCounts([]), { safe: 0, uncertain: 0, independent: 0 });
  assert.deepEqual(effectCounts(['safe', 'uncertain', 'independent'].map(effect)), {
    safe: 1,
    uncertain: 1,
    independent: 1,
  });
  assert.throws(() => effectCounts([effect('safe'), effect('safe')]), /DUPLICATE_EFFECT/);
  assert.throws(() => effectCounts([effect('__proto__')]));
  assert.throws(() => effectCounts([{ kind: 'effect', job: 'safe', epoch: 0 }]));
});
