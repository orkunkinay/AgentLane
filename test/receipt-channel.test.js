import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationReceipts, requireVerifier } from '../src/platform/receipts.js';
import { denied } from '../src/platform/policy.js';

const rule = {
  id: 'reserve',
  name: 'Page label',
  value: 'Private',
  receipt: 'intent-1',
  expect: { role: 'status', name: 'Reserved' },
};
const policy = {
  tenant: 'org',
  user: 'person',
  agent: 'reader',
  objective: 'test',
  origin: 'https://catalog.invalid',
  actions: [rule],
};
const refused = (error) => error.details?.code === 'RECEIPT_REQUIRED';
function channel(verifyReceipt, ms = 2500, onEvent) {
  const control = new AbortController();
  const events = [];
  let charged = 0;
  return {
    ...applicationReceipts({
      policy,
      verifyReceipt,
      signal: control.signal,
      remaining: () => ms,
      check: () => {
        if (control.signal.aborted) throw denied('GRANT_REVOKED');
      },
      charge: () => {
        charged++;
      },
      emit: (event, data) => {
        events.push({ event, ...data });
        onEvent?.(control);
      },
    }),
    control,
    events,
    charges: () => charged,
  };
}
test('a receipt grant needs a trusted function and checks an exact, unique marker', () => {
  for (const value of [null, undefined, true, 'https://service.invalid', {}])
    assert.throws(() => requireVerifier(policy, value), refused);
  requireVerifier({ actions: [] });
  const c = channel(() => {});
  assert.equal(c.forMarker({ ...rule.expect }), rule);
  assert.equal(c.forMarker({ ...rule.expect, role: 'text' }), undefined);
  assert.equal(c.forMarker(undefined), undefined);
});
test('receipt challenges include only operator metadata and do not survive cancellation', async () => {
  const requests = [],
    signals = [];
  const c = channel((request, signal) => {
    assert(Object.isFrozen(request));
    assert.deepEqual(Object.keys(request).sort(), [
      'actionId',
      'agent',
      'expiresAt',
      'id',
      'key',
      'objective',
      'origin',
      'phase',
      'tenant',
      'user',
    ]);
    assert.equal(request.key, rule.receipt);
    assert.equal(request.actionId, rule.id);
    assert(!signal.aborted);
    signals.push(signal);
    requests.push(request);
    return {
      id: request.id,
      key: request.key,
      state: request.phase === 'before' ? 'absent' : 'committed',
    };
  });
  await c.requireState(rule, 'before');
  await c.requireState(rule, 'verify');
  assert.notEqual(requests[0].id, requests[1].id);
  assert.equal(c.charges(), 2);
  assert(signals.every((s) => s.aborted));
  assert.deepEqual(c.events, [
    { event: 'receipt.checked', phase: 'before', confirmed: true },
    { event: 'receipt.checked', phase: 'verify', confirmed: true },
  ]);
});
test('reject missing, stale and overbroad evidence and contain verifier exceptions', async () => {
  let stale,
    getter = false;
  const c = channel(({ id, key }) => (stale ??= { id, key, state: 'committed' }));
  await c.requireState(rule, 'verify');
  await assert.rejects(c.requireState(rule, 'verify'), refused);
  for (const verifier of [
    () => {
      throw Error('CANARY');
    },
    () => true,
    () => null,
    ({ id, key }) => ({ id, key, state: 'pending' }),
    ({ id, key }) => ({ id, key, state: 'absent' }),
    ({ id }) => ({ id, key: 'wrong', state: 'committed' }),
    ({ id, key }) => ({ id, key, state: 'committed', private: 'CANARY' }),
    ({ id, key }) => Object.create({ id, key, state: 'committed' }),
    ({ id, key }) => ({
      id,
      key,
      get state() {
        getter = true;
        return 'committed';
      },
    }),
  ]) {
    const current = channel(verifier);
    await assert.rejects(
      current.requireState(rule, 'verify'),
      (e) => refused(e) && !JSON.stringify(e).includes('CANARY'),
    );
    assert(!JSON.stringify(current.events).includes('CANARY'));
  }
  assert.equal(getter, false);
});
test('an uncooperative verifier times out and event-time revocation invalidates a valid response', async () => {
  let local;
  const stuck = channel((_, signal) => {
    local = signal;
    return new Promise(() => {});
  }, 20);
  await assert.rejects(stuck.requireState(rule, 'before'), refused);
  assert(local.aborted);
  const revoked = channel(
    ({ id, key }) => ({ id, key, state: 'absent' }),
    2500,
    (control) => control.abort(),
  );
  await assert.rejects(
    revoked.requireState(rule, 'before'),
    (error) => error.details?.code === 'GRANT_REVOKED',
  );
});
