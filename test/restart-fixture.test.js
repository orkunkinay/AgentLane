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

test('a successful last boot alone cannot qualify a restarted worker', async () => {
  const { verifyTrial } = await import('../deploy/worker/restart-test.mjs');
  const report = {
    exit: 0,
    restarts: 2,
    oom: false,
    events: [
      { stage: 1, status: 'started' },
      { stage: 1, status: 'interrupted', exitCode: 71, dispatched: 0 },
      { stage: 2, status: 'started' },
      { stage: 2, status: 'receipt', job: 'safe' },
      { stage: 2, status: 'receipt', job: 'uncertain' },
      { stage: 2, status: 'interrupted', exitCode: 72, dispatched: 1 },
      { stage: 3, status: 'started' },
      { stage: 3, status: 'receipt', job: 'independent' },
      {
        stage: 3,
        status: 'verified',
        operatorRevoked: true,
        unknownHeld: true,
        effects: { safe: 1, uncertain: 1, independent: 1 },
        safeDispatches: 1,
        uncertainDispatches: 1,
        independentDispatches: 1,
      },
    ].map((e) => ({ schema: 1, event: 'restart-fixture', ...e })),
  };
  verifyTrial(report);
  for (const mutate of [
    (r) => (r.restarts = 3),
    (r) => (r.exit = 1),
    (r) => (r.oom = true),
    (r) => r.events.splice(4, 1),
    (r) => (r.events[5].dispatched = 0),
    (r) => (r.events[8].effects.uncertain = 2),
    (r) => (r.events[8].safeDispatches = 2),
    (r) => (r.events[8].unknownHeld = false),
  ]) {
    const changed = structuredClone(report);
    mutate(changed);
    assert.throws(() => verifyTrial(changed));
  }
});
