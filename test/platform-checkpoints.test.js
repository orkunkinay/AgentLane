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
test('a reader blocking close releases the local handle but keeps the durable input held', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = fixture(t);
  const store = openCheckpoints({ directory, secret });
  const spec = input();
  const active = store.begin(spec);
  active.before('save');
  const attempt = active.attempt;
  const reader = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  try {
    reader.exec('BEGIN');
    const seen = reader.prepare('SELECT state,pending FROM objective').get();
    assert.equal(seen.state, 'dispatched');
    assert.ok(seen.pending);
    // SQLite DELETE journalling cannot commit the unknown flag until the reader exits.
    assert.throws(() => active.close());
    assert.throws(() => active.used('save'));
  } finally {
    reader.close();
  }
  const resumed = store.begin(spec);
  assert.equal(resumed.attempt, attempt);
  assert.equal(resumed.state, 'unknown');
  assert.equal(resumed.used('save'), true);
  assert.throws(() => resumed.before('save'));
  assert.throws(() => resumed.verified());
  assert.throws(() => store.begin(spec));
  active.close();
  assert.throws(() => store.begin(spec));
  resumed.close();
  store.reconcile({ id: spec.id, attempt, evidenceSha256: 'f'.repeat(64), state: 'dispatched' });
  const confirmed = store.begin(spec);
  assert.equal(confirmed.steps, 1);
  assert.equal(confirmed.used('save'), true);
  confirmed.close();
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

test('operator retirement frees details while permanently blocking prior IDs', (t) => {
  const directory = fixture(t),
    spec = input();
  let store = openCheckpoints({ directory, secret });
  let a = store.begin(spec);
  const attempt = a.attempt;
  assert.throws(() => store.retire({ id: spec.id, attempt, evidenceSha256: '0'.repeat(64) }));
  assert.throws(() => store.compact());
  a.verified();
  a.close();
  assert.throws(() =>
    store.retire({ id: spec.id, attempt: 'stale', evidenceSha256: '0'.repeat(64) }),
  );
  assert.equal(
    store.retire({ id: spec.id, attempt, evidenceSha256: '0'.repeat(64) }).replayBlocked,
    true,
  );
  assert.deepEqual(store.retention(), {
    detail: 0,
    tombstones: 1,
    live: 0,
    detailLimit: 512,
    identityLimit: 65536,
  });
  assert.throws(() => store.begin(spec));
  assert.deepEqual(store.compact(), { compacted: true });
  store.close();
  store = openCheckpoints({ directory, secret });
  assert.throws(() => store.begin(spec));
  assert.throws(() => store.begin({ ...spec, objective: 'changed' }));
  store.begin({ ...spec, id: 'new-task' }).close();
  store.close();
});
test('unknown dispatch and outstanding inference require explicit abandonment evidence', (t) => {
  const directory = fixture(t),
    store = openCheckpoints({ directory, secret }),
    spec = input();
  let a = store.begin(spec);
  a.before('save');
  const attempt = a.attempt;
  a.close();
  assert.throws(() => store.retire({ id: spec.id, attempt, evidenceSha256: '0'.repeat(64) }));
  store.retire({
    id: spec.id,
    attempt,
    evidenceSha256: '0'.repeat(64),
    disposition: 'abandoned_unknown',
  });
  assert.throws(() => store.begin(spec));
  a = store.begin({ ...spec, id: 'inference' });
  a.reserveModel(10);
  const inferenceAttempt = a.attempt;
  a.close();
  assert.throws(() =>
    store.retire({ id: 'inference', attempt: inferenceAttempt, evidenceSha256: '0'.repeat(64) }),
  );
  store.retire({
    id: 'inference',
    attempt: inferenceAttempt,
    evidenceSha256: '0'.repeat(64),
    disposition: 'abandoned_unknown',
  });
  assert.equal(store.retention().tombstones, 2);
  store.close();
});
test('retirement migrates old metadata and compacts safe WAL stores', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = fixture(t),
    spec = input();
  let store = openCheckpoints({ directory, secret }),
    a = store.begin(spec);
  const attempt = a.attempt;
  a.close();
  store.close();
  let db = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  const originalScope = db.prepare('SELECT scope FROM objective').get().scope;
  db.exec('DROP TABLE retired; PRAGMA user_version=0; PRAGMA journal_mode=WAL;');
  db.close();
  store = openCheckpoints({ directory, secret });
  store.retire({ id: spec.id, attempt, evidenceSha256: '0'.repeat(64) });
  store.compact();
  store.close();
  db = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
  const oldReader = db.prepare('SELECT scope,state FROM objective').get();
  assert.equal(oldReader.state, 'retired');
  assert.notEqual(oldReader.scope, originalScope);
  assert.equal(db.prepare('SELECT count(*) AS n FROM budget').get().n, 0);
  db.close();
});

test('retired identities survive actual worker death and reject old-reader scope', async (t) => {
  const directory = fixture(t),
    spec = input();
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {openCheckpoints} from './src/platform/checkpoints.js'; const s=openCheckpoints({directory:process.argv[1],secret:Buffer.alloc(32,7)}); const a=s.begin(JSON.parse(process.argv[2])); const attempt=a.attempt;a.verified();a.close();s.retire({id:'task',attempt,evidenceSha256:'0'.repeat(64)});process.send('retired');setInterval(()=>{},1000);`,
      directory,
      JSON.stringify(spec),
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await once(child, 'message', { signal: AbortSignal.timeout(15000) });
  const end = once(child, 'exit');
  child.kill('SIGKILL');
  await end;
  const store = openCheckpoints({ directory, secret });
  assert.throws(() => store.begin(spec));
  assert.equal(store.retention().tombstones, 1);
  store.close();
});
test('identity cap remains closed after all detailed rows are retired', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = fixture(t),
    spec = input();
  let store = openCheckpoints({ directory, secret });
  store.close();
  const db = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  db.exec('BEGIN IMMEDIATE');
  const insert = db.prepare(
    "INSERT INTO objective(id,scope,attempt,state,steps) VALUES(?,'sentinel','fixture','retired',0)",
  );
  for (let i = 0; i < 65536; i++) insert.run('synthetic-' + i);
  db.exec('COMMIT');
  db.close();
  store = openCheckpoints({ directory, secret });
  assert.equal(store.retention().detail, 0);
  assert.equal(store.retention().tombstones, 65536);
  assert.throws(() => store.begin(spec));
  store.close();
});

test('unsafe SQLite sidecars and future schemas fail closed without dropping metadata', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { writeFileSync, unlinkSync } = await import('node:fs');
  const directory = fixture(t);
  let store = openCheckpoints({ directory, secret });
  store.close();
  const sidecar = join(directory, 'checkpoints.sqlite-wal');
  writeFileSync(sidecar, 'unsafe', { mode: 0o644 });
  assert.throws(() => openCheckpoints({ directory, secret }));
  assert.equal(readFileSync(sidecar, 'utf8'), 'unsafe');
  unlinkSync(sidecar);
  const db = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  db.exec('PRAGMA user_version=2');
  db.close();
  assert.throws(() => openCheckpoints({ directory, secret }));
});

test('a reader-blocked store close releases its lock and leaves pending work uncertain on reopen', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = fixture(t);
  const store = openCheckpoints({ directory, secret });
  const spec = input();
  const active = store.begin(spec);
  active.chargeOperation();
  const inference = active.reserveModel(50);
  active.recordUsage(inference, 10, 1);
  active.before('save');
  const attempt = active.attempt;
  const budget = active.budget;
  const reader = new DatabaseSync(join(directory, 'checkpoints.sqlite'));
  let resumedStore;
  try {
    reader.exec('BEGIN');
    assert.equal(reader.prepare('SELECT state FROM objective').get().state, 'dispatched');
    assert.throws(
      () => store.close(),
      (error) => (error.errcode & 0xff) === 5,
    );
    reader.exec('ROLLBACK');
    resumedStore = openCheckpoints({ directory, secret });
    const resumed = resumedStore.begin(spec);
    assert.equal(resumed.state, 'unknown');
    assert.equal(resumed.attempt, attempt);
    assert.equal(resumed.used('save'), true);
    assert.deepEqual(resumed.budget, budget);
    assert.throws(() => resumed.before('save'));
    assert.throws(() => active.committed());
    assert.throws(() => active.refused());
    assert.throws(() => active.chargeOperation());
    assert.deepEqual(resumed.budget, budget);
    resumed.close();
    assert.throws(() =>
      resumedStore.retire({ id: spec.id, attempt, evidenceSha256: 'a'.repeat(64) }),
    );
    resumedStore.retire({
      id: spec.id,
      attempt,
      evidenceSha256: 'a'.repeat(64),
      disposition: 'abandoned_unknown',
    });
    assert.throws(() => resumedStore.begin(spec));
  } finally {
    reader.close();
    resumedStore?.close();
    store.close();
  }
});
