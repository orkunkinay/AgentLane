import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openCheckpoints } from '../src/platform/checkpoints.js';
import { policyFor } from '../src/platform/policy.js';
const secret = Buffer.alloc(32, 7);
function input() {
  return {
    id: 'task',
    objective: 'PRIVATE OBJECTIVE',
    goal: { role: 'status', name: 'PRIVATE GOAL' },
    policy: policyFor({
      tenant: 'tenant',
      user: 'user',
      agent: 'agent',
      objective: 'goal',
      readRoles: ['textbox', 'button', 'status'],
      origin: 'https://example.test',
      urls: ['https://example.test/PRIVATE'],
      expiresAt: Date.now() + 60000,
      actions: [
        {
          id: 'save',
          mode: 'fill',
          role: 'textbox',
          name: 'PRIVATE NAME',
          value: 'PRIVATE VALUE',
          approval: 'routine',
        },
      ],
    }),
  };
}
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'al-checkpoints-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
test('checkpoints bind all constraints, retain used actions, and store metadata only', (t) => {
  const directory = fixture(t);
  let store = openCheckpoints({ directory, secret });
  const spec = input();
  let a = store.begin(spec);
  assert.equal(a.state, 'ready');
  assert.throws(() => store.begin(spec));
  a.before('save');
  a.refused();
  assert.equal(a.used('save'), false);
  a.before('save');
  a.committed();
  assert.equal(a.steps, 1);
  assert.equal(a.used('save'), true);
  a.close();
  store.close();
  store = openCheckpoints({ directory, secret });
  a = store.begin({
    ...spec,
    policy: policyFor({ ...spec.policy, expiresAt: Date.now() + 120000 }),
  });
  assert.equal(a.state, 'dispatched');
  assert.throws(() => a.before('save'));
  a.verified();
  a.close();
  assert.throws(() => store.begin({ ...spec, objective: 'changed' }));
  assert.throws(() =>
    store.begin({
      ...spec,
      policy: policyFor({
        ...spec.policy,
        actions: [{ ...spec.policy.actions[0], value: 'changed' }],
      }),
    }),
  );
  store.close();
  assert.throws(() => openCheckpoints({ directory, secret: Buffer.alloc(32, 8) }));
  for (const name of readdirSync(directory))
    assert.ok(!readFileSync(join(directory, name)).includes(Buffer.from('PRIVATE')));
});
test('concurrent stores fail closed and pending close needs exact reconciliation', (t) => {
  const directory = fixture(t),
    store = openCheckpoints({ directory, secret }),
    spec = input();
  assert.throws(() => openCheckpoints({ directory, secret }));
  let a = store.begin(spec);
  a.before('save');
  const attempt = a.attempt;
  a.close();
  a = store.begin(spec);
  assert.equal(a.state, 'unknown');
  assert.throws(() => a.before('save'));
  a.close();
  assert.throws(() =>
    store.reconcile({
      id: 'task',
      attempt: 'wrong',
      evidenceSha256: '0'.repeat(64),
      state: 'verified',
    }),
  );
  store.reconcile({ id: 'task', attempt, evidenceSha256: '0'.repeat(64), state: 'dispatched' });
  a = store.begin(spec);
  assert.equal(a.used('save'), true);
  assert.equal(a.steps, 1);
  a.close();
  store.close();
});
for (const committed of [false, true])
  test(`actual process death retains ${committed ? 'acknowledged' : 'uncertain'} action`, async (t) => {
    const directory = fixture(t),
      spec = input();
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {openCheckpoints} from './src/platform/checkpoints.js'; const s=openCheckpoints({directory:process.argv[1],secret:Buffer.alloc(32,7)}); const a=s.begin(JSON.parse(process.argv[2])); a.before('save'); ${committed ? 'a.committed();' : ''} process.send('ready'); setInterval(()=>{},1000);`,
        directory,
        JSON.stringify(spec),
      ],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    t.after(() => child.kill('SIGKILL'));
    await once(child, 'message', { signal: AbortSignal.timeout(10000) });
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    const store = openCheckpoints({ directory, secret }),
      a = store.begin(spec);
    assert.equal(a.state, committed ? 'dispatched' : 'unknown');
    assert.equal(a.used('save'), true);
    assert.throws(() => a.before('save'));
    a.close();
    store.close();
  });

test('checkpoint authorization scope includes models, budgets and identities', (t) => {
  const directory = fixture(t),
    store = openCheckpoints({ directory, secret }),
    spec = input();
  store.begin(spec).close();
  for (const change of [
    { tenant: 'other' },
    { budgets: { ...spec.policy.budgets, steps: 4 } },
    { models: [{ id: 'other-model', roles: ['button'], vision: false }] },
  ])
    assert.throws(() => store.begin({ ...spec, policy: policyFor({ ...spec.policy, ...change }) }));
  store.close();
});

test('older acknowledged checkpoints require evidence for the last action before another dispatch', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = fixture(t);
  const spec = input();
  spec.policy = policyFor({
    ...spec.policy,
    actions: [
      { ...spec.policy.actions[0], expect: { role: 'status', name: 'PRIVATE step' } },
      { id: 'next', mode: 'click', role: 'button', name: 'PRIVATE next' },
    ],
  });
  let store = openCheckpoints({ directory, secret });
  let a = store.begin(spec);
  a.before('save');
  a.committed();
  a.close();
  store.close();
  const legacy = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  legacy.exec('ALTER TABLE objective DROP COLUMN verification');
  legacy.close();
  store = openCheckpoints({ directory, secret });
  a = store.begin(spec);
  assert.equal(a.awaiting, 'save');
  assert.throws(() => a.before('next'));
  assert.throws(() => a.stepVerified('next'));
  a.stepVerified('save');
  assert.equal(a.awaiting, undefined);
  a.before('next');
  const attempt = a.attempt;
  a.close();
  store.reconcile({ id: spec.id, attempt, state: 'dispatched', evidenceSha256: 'c'.repeat(64) });
  a = store.begin(spec);
  assert.equal(a.awaiting, 'next');
  a.verified();
  assert.equal(a.awaiting, undefined);
  a.close();
  store.close();
  for (const name of readdirSync(directory))
    assert(!readFileSync(join(directory, name)).includes('PRIVATE'));
});

test('operation and inference accounting survive reopen and include refused attempts', (t) => {
  const directory = fixture(t);
  const spec = input();
  spec.policy = policyFor({
    ...spec.policy,
    budgets: { operations: 1, modelCalls: 2, tokens: 2000, outputTokens: 80, steps: 1 },
  });
  let store = openCheckpoints({ directory, secret });
  let a = store.begin(spec);
  const deadline = a.budget.deadline;
  a.chargeOperation();
  const first = a.reserveModel(500);
  a.recordUsage(first, 1500, 50);
  a.before('save');
  a.refused();
  assert.equal(a.steps, 0);
  a.close();
  store.close();
  store = openCheckpoints({ directory, secret });
  a = store.begin(spec);
  assert.deepEqual(a.budget, {
    deadline,
    operations: 1,
    attempts: 1,
    modelCalls: 1,
    tokens: 1550,
    usageUnknown: false,
  });
  const exhausted = (e) => e.details?.code === 'BUDGET_EXHAUSTED';
  assert.throws(() => a.chargeOperation(), exhausted);
  assert.throws(() => a.before('save'), exhausted);
  assert.throws(() => a.reserveModel(451), exhausted);
  const second = a.reserveModel(450);
  assert.notEqual(first, second);
  assert.throws(() => a.recordUsage(first, 500, 200));
  assert.equal(a.budget.usageUnknown, true);
  assert.throws(
    () => a.reserveModel(1),
    (e) => e.details?.code === 'MODEL_USAGE_UNKNOWN',
  );
  a.recordUsage(second, 20, 15);
  assert.throws(() => a.recordUsage(second, 20, 15));
  assert.equal(a.budget.tokens, 1585);
  assert.throws(() => a.reserveModel(1), exhausted);
  a.close();
  store.close();
});
test('a process killed during model inference leaves an outstanding cost reservation', async (t) => {
  const directory = fixture(t);
  const spec = input();
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { openCheckpoints } from './src/platform/checkpoints.js'; const store=openCheckpoints({directory:process.argv[1],secret:Buffer.alloc(32,7)});const a=store.begin(JSON.parse(process.argv[2]));a.reserveModel(1000);process.send('ready');setInterval(()=>{},1000);",
      directory,
      JSON.stringify(spec),
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await once(child, 'message', { signal: AbortSignal.timeout(15000) });
  const exit = once(child, 'exit');
  child.kill('SIGKILL');
  await exit;
  const store = openCheckpoints({ directory, secret });
  const a = store.begin(spec);
  assert.equal(a.budget.usageUnknown, true);
  assert.equal(a.budget.modelCalls, 1);
  assert.throws(
    () => a.reserveModel(1),
    (e) => e.details?.code === 'MODEL_USAGE_UNKNOWN',
  );
  assert(a.outstandingInference);
  a.recordUsage(a.outstandingInference, 43, 3);
  assert.equal(a.outstandingInference, undefined);
  assert.equal(a.budget.tokens, 46);
  a.close();
  store.close();
});
