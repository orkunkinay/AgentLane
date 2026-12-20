import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectChrome, createIsolatedSession, openCheckpoints } from '../src/platform/index.js';
import { executionSession } from '../src/platform/session.js';

const origin = 'https://service.invalid';
const url = origin + '/test';
const marker = { role: 'status', name: 'Saved' };
const goal = { role: 'heading', name: 'Finished' };
const save = {
  id: 'save',
  name: 'Save',
  role: 'button',
  mode: 'click',
  receipt: 'do-not-log-intent',
  expect: marker,
};
const other = { id: 'next', name: 'Next', role: 'button', mode: 'click', approval: 'routine' };
const matches = (code) => (e) => e.code === code;
const item = ({ role, name }) => ({
  role,
  name,
  x: 44,
  y: 60,
  enabled: true,
  ref: randomBytes(16).toString('hex'),
});
const policy = (overrides = {}) => ({
  tenant: 'tenant',
  user: 'user',
  agent: 'report',
  objective: 'save',
  origin,
  urls: [url],
  actions: [save, other],
  readRoles: ['button', 'heading', 'status'],
  maxScrolls: 1,
  models: [{ id: 'fixture', roles: ['button', 'status'] }],
  expiresAt: Date.now() + 60000,
  ...overrides,
});
const reply = (request, state) => ({ id: request.id, key: request.key, state });

async function fixture(t, options = {}) {
  const events = [],
    inputs = [],
    challenges = [],
    reviews = [],
    inferences = [];
  const state = { origin, revision: 'rev', truncated: false, items: [item(save), item(other)] };
  const ledger = { before: 'absent', verify: 'pending' };
  const backend = {
    async open() {},
    async close() {},
    async navigate() {
      inputs.push('navigate');
    },
    async capture() {
      return { frame: randomUUID(), revision: state.revision };
    },
    async read() {
      return state;
    },
    async perform(request) {
      inputs.push(request.id ?? request.mode);
      if (request.id === save.id) state.items.push(item(marker));
      if (request.id === other.id) state.items.push(item(goal));
      return { performed: true };
    },
  };
  const session = executionSession({
    backend,
    policy: policy(options.policy),
    boundary: 'fixture',
    models: [
      {
        id: 'fixture',
        async infer(request) {
          inferences.push(request);
          return {
            output: { choice: 0 },
            usage: { inputTokens: 12, outputTokens: 2, cachedInputTokens: 0 },
          };
        },
      },
    ],
    approve: async (request) => {
      reviews.push(request);
      return { id: request.id, approved: options.approve !== false };
    },
    verifyReceipt: async (request, signal) => {
      challenges.push(request);
      return options.verifyReceipt
        ? options.verifyReceipt(request, signal)
        : reply(request, ledger[request.phase]);
    },
    onEvent: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
    checkpoints: options.checkpoints,
    signal: options.signal,
  });
  t.after(() => session.close());
  await session.open();
  return { session, state, inputs, events, ledger, reviews, inferences, challenges, backend };
}
test('requesting fields never substitutes a visible marker for an application receipt', async (t) => {
  for (const committed of [false, true]) {
    const h = await fixture(t);
    h.state.items.push(item(goal));
    if (committed) h.ledger.verify = 'committed';
    const receipt = await h.session.execute('save', {
      returning: [{ name: 'report', role: 'heading', type: 'string' }],
    });
    assert.deepEqual(h.inputs, ['save']);
    assert.equal(h.reviews.length, 1);
    assert.equal(h.challenges.length, 2);
    if (committed) {
      assert.equal(receipt.evidence, 'application');
      assert.equal(receipt.returned.report, goal.name);
    } else {
      assert.equal(receipt.status, 'unverified');
      assert(!('returned' in receipt));
      await assert.rejects(h.session.execute('next'), matches('VERIFICATION_REQUIRED'));
    }
  }
});
test('factories refuse a missing application verifier before starting or connecting to a browser', async () => {
  for (const start of [connectChrome, createIsolatedSession])
    await assert.rejects(start({ policy: policy() }), matches('RECEIPT_REQUIRED'));
});
test('denied approval stops before any receipt call, receipt refusals stop before browser input', async (t) => {
  const denied = await fixture(t, { approve: false });
  await assert.rejects(denied.session.execute('save'), matches('APPROVAL_DENIED'));
  assert.equal(denied.challenges.length, 0);
  assert.equal(denied.inputs.length, 0);
  for (const before of ['pending', 'committed', 'invalid']) {
    const h = await fixture(t);
    h.ledger.before = before;
    await assert.rejects(h.session.execute('save'), matches('RECEIPT_REQUIRED'));
    assert.equal(h.reviews.length, 1);
    assert.equal(h.challenges.length, 1);
    assert.equal(h.challenges[0].phase, 'before');
    assert.equal(h.inputs.length, 0);
    assert.equal(h.session.stats().steps, 0);
  }
});
test('a visible marker is insufficient for deterministic, intelligent, wait and objective results', async (t) => {
  const h = await fixture(t);
  h.state.items.push(item(marker));
  for (const run of [
    () => h.session.execute('save'),
    () => h.session.act('click Save'),
    () => h.session.waitFor(marker, 0),
  ])
    await assert.rejects(run(), matches('RECEIPT_REQUIRED'));
  const objective = () => h.session.agent('Save only', { goal: marker });
  const result = await objective();
  assert.equal(result.status, 'unverified');
  assert.equal(result.verificationError, 'RECEIPT_REQUIRED');
  h.ledger.verify = 'committed';
  for (const receipt of [await h.session.execute('save'), await h.session.act('Save')]) {
    assert.equal(receipt.performed, false);
    assert.equal(receipt.status, 'already_satisfied');
    assert.equal(receipt.evidence, 'application');
  }
  assert.equal((await objective()).evidence, 'application');
  assert.equal(h.inferences.length + h.inputs.length + h.reviews.length, 0);
  assert(h.challenges.every((c) => c.phase === 'verify'));
  await assert.rejects(h.session.execute('next', { expect: marker }), matches('CAPABILITY_DENIED'));
});
test('a forged marker cannot release input and eventual ledger commitment releases it once', async (t) => {
  const h = await fixture(t);
  const receipt = await h.session.execute('save', { timeoutMs: 0 });
  assert.deepEqual(receipt, {
    id: 'save',
    status: 'unverified',
    performed: true,
    verified: false,
    verificationError: 'RECEIPT_REQUIRED',
  });
  assert.equal(h.session.stats().operations, 9);
  await h.session.inspect();
  assert(h.session.stats().pendingVerification);
  for (const run of [
    () => h.session.execute('next'),
    () => h.session.act('Next'),
    () => h.session.navigate(url),
    () => h.session.scroll('down'),
  ])
    await assert.rejects(run(), matches('VERIFICATION_REQUIRED'));
  await assert.rejects(h.session.waitFor(marker, 0), matches('RECEIPT_REQUIRED'));
  h.ledger.verify = 'committed';
  assert(await h.session.waitFor(marker, 0));
  assert(!h.session.stats().pendingVerification);
  await h.session.execute('next');
  assert.deepEqual(h.inputs, ['save', 'next']);
  assert.deepEqual(
    h.challenges.map((c) => c.phase),
    ['before', 'verify', 'verify', 'verify'],
  );
  assert.equal(h.reviews.length, 1);
  assert(!JSON.stringify(h.events).includes(save.receipt));
});
test('receipt verification works with planning and never sends the key to inference or a cached plan', async (t) => {
  const h = await fixture(t);
  h.ledger.verify = 'committed';
  const result = await h.session.act('Complete the application');
  assert.equal(result.status, 'verified');
  assert.equal(result.evidence, 'application');
  assert(!result.reused);
  assert.equal(h.inferences.length, 1);
  assert(!JSON.stringify(h.inferences).includes(save.receipt));
  assert.equal(h.session.stats().cacheHits, 0);
  assert.deepEqual(h.inputs, ['save']);
  assert.equal(h.challenges.length, 2);
  assert.notEqual(h.challenges[0].id, h.challenges[1].id);
});
test('expiration, cancellation or unavailable application evidence cannot authorize more work', async (t) => {
  const limit = await fixture(t, { policy: { budgets: { operations: 6 } } });
  await assert.rejects(limit.session.execute('save'), matches('BUDGET_EXHAUSTED'));
  assert.equal(limit.inputs.length, 0);
  const capped = await fixture(t, { policy: { budgets: { operations: 8 } } });
  const unverified = await capped.session.execute('save', { timeoutMs: 0 });
  assert.equal(unverified.status, 'unverified');
  assert.equal(unverified.verificationError, 'BUDGET_EXHAUSTED');
  assert.equal(capped.challenges.length, 1);
  assert.deepEqual(capped.inputs, ['save']);
  const controller = new AbortController();
  const cancelled = await fixture(t, {
    signal: controller.signal,
    verifyReceipt: async (request) => {
      controller.abort();
      return reply(request, 'absent');
    },
  });
  await assert.rejects(cancelled.session.execute('save'), matches('OPERATION_CANCELLED'));
  assert.equal(cancelled.inputs.length, 0);
  const secret = await fixture(t, {
    verifyReceipt: async () => {
      throw Error('private-diagnostic');
    },
  });
  await assert.rejects(
    secret.session.execute('save'),
    (e) => e.code === 'RECEIPT_REQUIRED' && !JSON.stringify(e).includes('private-diagnostic'),
  );
  assert(!JSON.stringify(secret.events).includes('private-diagnostic'));
});
test('a restarted attempt verifies a held receipt before accepting even a different visible objective', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'receipt-checkpoints-')),
    secret = randomBytes(32);
  let store = openCheckpoints({ directory, secret });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const run = (h) => h.session.agent('Save and finish', { goal, runId: 'save', timeoutMs: 0 });
  const first = await fixture(t, { checkpoints: store });
  const dispatch = await run(first);
  assert.equal(dispatch.status, 'unverified');
  assert.equal(dispatch.verificationError, 'RECEIPT_REQUIRED');
  assert.deepEqual(first.inputs, ['save']);
  await first.session.close();
  store.close();
  store = openCheckpoints({ directory, secret });
  const different = await fixture(t, {
    checkpoints: store,
    policy: { actions: [{ ...save, receipt: 'changed' }, other] },
  });
  await assert.rejects(run(different), matches('CHECKPOINT_REFUSED'));
  const resumed = await fixture(t, { checkpoints: store });
  resumed.state.items.push(item(goal));
  assert.equal((await run(resumed)).verificationError, 'VERIFICATION_REQUIRED');
  resumed.state.items.push(item(marker));
  const waiting = await run(resumed);
  assert.equal(waiting.verificationError, 'RECEIPT_REQUIRED');
  assert.equal(waiting.steps, 1);
  await resumed.session.inspect();
  await assert.rejects(resumed.session.execute('next'), matches('VERIFICATION_REQUIRED'));
  resumed.ledger.verify = 'committed';
  const result = await run(resumed);
  assert.equal(result.status, 'verified');
  assert.equal(result.steps, 1);
  assert.equal((await run(resumed)).evidence, 'checkpoint');
  assert.deepEqual(
    resumed.challenges.map((c) => c.phase),
    ['verify', 'verify'],
  );
  assert.equal(resumed.inferences.length + resumed.inputs.length + resumed.reviews.length, 0);
  store.close();
  for (const file of readdirSync(directory))
    assert(!readFileSync(join(directory, file)).includes(save.receipt));
});

function conflictingBroker(h) {
  h.backend.perform = async () => {
    const error = new Error('private broker details');
    error.details = { code: 'RECEIPT_CONFLICT', mayHaveExecuted: false };
    throw error;
  };
}
test('a conflicting application operation holds fallback inputs without claiming a local effect', async (t) => {
  const h = await fixture(t);
  conflictingBroker(h);
  await assert.rejects(
    h.session.execute('save'),
    (error) =>
      error.code === 'RECEIPT_CONFLICT' &&
      error.details.retrySafe === false &&
      error.details.mayHaveExecuted === false &&
      !JSON.stringify(error).includes('private broker'),
  );
  assert.equal(h.session.stats().denials, 1);
  assert.equal(h.session.stats().unknown, false);
  assert.equal(h.session.stats().pendingVerification, true);
  assert.deepEqual(h.inputs, []);
  for (const run of [
    () => h.session.execute('next'),
    () => h.session.navigate(url),
    () => h.session.scroll('down'),
  ])
    await assert.rejects(run(), matches('VERIFICATION_REQUIRED'));
  h.state.items.push(item(marker));
  await assert.rejects(h.session.waitFor(marker, 0), matches('RECEIPT_REQUIRED'));
  assert(h.session.stats().pendingVerification);
  h.ledger.verify = 'committed';
  assert.equal(await h.session.waitFor(marker, 0), true);
  assert.equal(h.session.stats().pendingVerification, false);
  assert.deepEqual(h.inputs, []);
  assert.deepEqual(
    h.challenges.map((c) => c.phase),
    ['before', 'verify', 'verify'],
  );
  assert(!JSON.stringify(h.events).includes(save.receipt));
});
test('a conflicting checkpoint requires independent evidence on resume and credits zero local steps', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'receipt-conflict-')),
    secret = randomBytes(32);
  let store = openCheckpoints({ directory, secret });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const run = (h) => h.session.agent('Save and finish', { goal, runId: 'contested', timeoutMs: 0 });
  const first = await fixture(t, { checkpoints: store });
  conflictingBroker(first);
  const result = await run(first);
  assert.equal(result.status, 'unverified');
  assert.equal(result.verificationError, 'RECEIPT_CONFLICT');
  assert.equal(result.steps, 0);
  assert.equal(result.budget.attempts, 1);
  await first.session.close();
  store.close();
  store = openCheckpoints({ directory, secret });
  const next = await fixture(t, { checkpoints: store });
  next.state.items.push(item(goal));
  assert.equal((await run(next)).verificationError, 'VERIFICATION_REQUIRED');
  next.state.items.push(item(marker));
  assert.equal((await run(next)).verificationError, 'RECEIPT_REQUIRED');
  next.ledger.verify = 'committed';
  const settled = await run(next);
  assert.equal(settled.status, 'verified');
  assert.equal(settled.steps, 0);
  assert.equal(settled.budget.attempts, 1);
  assert.equal(next.reviews.length + next.inputs.length + next.inferences.length, 0);
  assert.deepEqual(
    next.challenges.map((c) => c.phase),
    ['verify', 'verify'],
  );
});
