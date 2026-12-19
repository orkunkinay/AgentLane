import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { attentionControl } from '../src/attention-control.js';
test('admission denies unknown authority, pressure, bursts and human suspension', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'attention-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let memory = 1e9,
    time = 0;
  const gate = new AttentionFirewall('browser', {
    directory,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    free: () => memory,
    clock: () => time,
  });
  for (const name of ['__proto__', 'constructor', 'foreground', 'openShell'])
    assert.throws(() => gate.require(name), /Unsupported/);
  for (let i = 0; i < 24; i++) gate.require('screenshot');
  assert.throws(() => gate.require('screenshot'), /rate limited/);
  time += 1000;
  gate.require('screenshot');
  memory = 0;
  assert.throws(() => gate.require('screenshot'), /memory pressure/);
  writeFileSync(join(directory, 'attention-paused'), '');
  assert.throws(() => gate.require('type'), /suspended/);
  gate.require('close');
  assert.equal(gate.recent.at(-2).decision, 'suspended');
});

test('Darwin memory budget counts reclaimable pages and rejects incomplete samples', async () => {
  const { purgeableBytes } = await import('../src/memory-budget.js');
  assert.equal(
    purgeableBytes(
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages purgeable: 10000.\n',
    ),
    163840000,
  );
  assert.equal(purgeableBytes('Pages inactive: 99999.'), 0);
});

test('worker and dispatch budgets adapt to CPU and battery conditions', async () => {
  const { scheduleFor } = await import('../src/resource-policy.js');
  assert.equal(scheduleFor({ cores: 8, load: 11, battery: null }).mode, 'conserve');
  assert.equal(scheduleFor({ cores: 8, load: 1, battery: 4 }).allowExpensive, false);
  assert.equal(scheduleFor({ cores: 8, load: 1, battery: null }).workerDelayMs, 25);
});

test('one busy browser connection leaves budget for a peer under both resource modes', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-admission-share-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const trials = [];
  for (const [mode, unitsPerSecond] of [
    ['balanced', 40],
    ['conserve', 12],
  ]) {
    let clock = 0;
    const gate = new AttentionFirewall('browser', {
      directory,
      policy: () => ({ mode, unitsPerSecond, allowExpensive: true }),
      free: () => 1e9,
      clock: () => clock,
    });
    const busy = { owner: {}, competing: true };
    const peer = { owner: {}, competing: true };
    const attempts = Array.from({ length: 24 }, () => gate.inspect('structure', busy));
    const peerBurst = gate.inspect('click', peer);
    let peerAdmitted = 0;
    for (let i = 0; i < 8; i++) {
      clock += Math.ceil(2000 / unitsPerSecond);
      gate.inspect('structure', busy);
      if (gate.inspect('click', peer) === 'allowed') peerAdmitted++;
    }
    trials.push({
      mode,
      busyBurst: attempts.filter((result) => result === 'allowed').length,
      peerBurst,
      peerAdmitted,
    });
  }
  assert.deepEqual(trials, [
    { mode: 'balanced', busyBurst: 12, peerBurst: 'allowed', peerAdmitted: 8 },
    { mode: 'conserve', busyBurst: 12, peerBurst: 'allowed', peerAdmitted: 8 },
  ]);
});

test('browser owner limits preserve the standalone burst and the shared ceiling', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-admission-ceiling-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let clock = 0;
  const gate = new AttentionFirewall('browser', {
    directory,
    policy: () => ({ mode: 'conserve', unitsPerSecond: 12, allowExpensive: true }),
    clock: () => clock,
    free: () => 1e9,
  });
  const first = { owner: {} };
  for (let i = 0; i < 24; i++) gate.require('structure', first);
  const assertLimited = (scope) => (error) => {
    assert.equal(error.details?.code, 'RESOURCE_BUSY');
    assert.equal(error.details?.retrySafe, true);
    assert.equal(error.details?.mayHaveExecuted, false);
    assert.equal(error.details?.resource?.mode, 'conserve');
    assert.equal(error.details?.resource?.scope, scope);
    assert.ok(Number.isInteger(error.details.resource.retryAfterMs));
    return true;
  };
  assert.throws(() => gate.require('structure', first), assertLimited('shared'));
  clock += 1000 / 6;
  const newcomer = { owner: {}, competing: true };
  assert.throws(
    () => gate.require('structure', { ...first, competing: true }),
    assertLimited('owner'),
  );
  gate.require('structure', newcomer);
  assert.throws(
    () => gate.require('click', { owner: {}, competing: true }),
    assertLimited('shared'),
  );
  gate.require('handoff', first);
  gate.require('close', newcomer);
});

test('rate refusals identify the earliest refill in the current mode', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-admission-delay-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let clock = 0;
  let free = 1e9;
  const gate = new AttentionFirewall('browser', {
    directory,
    free: () => free,
    clock: () => clock,
    policy: () => ({ mode: 'conserve', unitsPerSecond: 12, allowExpensive: true }),
  });
  const owner = { owner: {}, competing: true };
  for (let i = 0; i < 12; i++) gate.require('structure', owner);
  const assertDelay = (expected) => (error) => {
    assert.equal(error.details?.resource?.retryAfterMs, expected);
    assert.equal(error.details.retrySafe, true);
    assert.equal(error.details.mayHaveExecuted, false);
    return true;
  };
  assert.throws(() => gate.require('structure', owner), assertDelay(334));
  clock += 333;
  assert.throws(() => gate.require('structure', owner), assertDelay(1));
  clock++;
  gate.require('structure', owner);

  const shared = new AttentionFirewall('browser', {
    directory,
    free: () => free,
    clock: () => clock,
    policy: () => ({ mode: 'conserve', unitsPerSecond: 12, allowExpensive: true }),
  });
  for (let i = 0; i < 24; i++) shared.require('structure');
  assert.throws(() => shared.require('structure'), assertDelay(167));
  clock += 167;
  shared.require('structure');

  free = 0;
  assert.throws(() => gate.require('structure', owner), assertDelay(undefined));
});

test('observed GPU, thermal, network and low-power conditions constrain admission', async () => {
  const { scheduleFor } = await import('../src/resource-policy.js');
  const base = { load: 1, cores: 8, battery: null };
  for (const pressure of [
    { lowPower: true },
    { thermal: 2 },
    { gpuPercent: 90 },
    { networkBytesPerSecond: 9000000 },
  ])
    assert.equal(scheduleFor({ ...base, ...pressure }).mode, 'conserve');
  const critical = scheduleFor({ ...base, thermal: 3 });
  assert.equal(critical.allowExpensive, false);
  const gate = new AttentionFirewall('browser', {
    policy: () => critical,
    free: () => 1e9,
    directory: tmpdir(),
  });
  assert.equal(gate.inspect('screenshot'), 'thermal limit');
  assert.equal(gate.inspect('close'), 'allowed');
});

test('read-only admission rechecks emergency suspension and releases a cancelled wait', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'al-read-wait-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gate = new AttentionFirewall('workspace', {
    directory: dir,
    free: () => 0,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
  });
  const abort = new AbortController();
  const reads = Array.from({ length: 4 }, () =>
    gate.admitObservation('workspace_diff', abort.signal),
  );
  await assert.rejects(gate.admitObservation('workspace_diff'), /capacity/);
  abort.abort();
  assert.ok((await Promise.allSettled(reads)).every((r) => r.status === 'rejected'));
  const held = gate.admitObservation('workspace_diff');
  writeFileSync(join(dir, 'attention-paused'), '');
  await assert.rejects(held, /suspended/);
  assert.equal(gate.observations, 0);
});

test('a completed pause cycle invalidates read-only admission despite restored resources', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-read-generation-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let memory = 0;
  const gate = new AttentionFirewall('workspace', {
    directory,
    free: () => memory,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
  });
  const original = gate.admitObservation('workspace_diff');
  attentionControl('pause', directory);
  attentionControl('resume', directory);
  memory = 1e9;
  await assert.rejects(
    original,
    (error) =>
      error.details?.code === 'OPERATION_CANCELLED' &&
      error.details.mayHaveExecuted === false &&
      error.details.pauseReason === 'generation_changed',
  );
  assert.equal(gate.observations, 0);
  assert.equal(await gate.admitObservation('workspace_diff'), gate.pauseGeneration());
});

test('staged bitmap admission waits for a fresh memory sample but a pause invalidates the wait', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-render-admission-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const operation of [
    'workspace_editor_observe',
    'workspace_preview',
    'workspace_editor_input',
  ]) {
    let available = false;
    const firewall = new AttentionFirewall('workspace', {
      directory,
      free: () => (available ? 1e9 : 0),
      policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    });
    const pending = firewall.admitBeforeDispatch(operation);
    assert.equal(firewall.recent.at(-1).decision, 'memory pressure');
    available = true;
    assert.equal(await pending, firewall.pauseGeneration());
    available = false;
    const cancelled = firewall.admitBeforeDispatch(operation);
    attentionControl('pause', directory);
    attentionControl('resume', directory);
    available = true;
    await assert.rejects(
      cancelled,
      (e) => e.details?.code === 'OPERATION_CANCELLED' && e.details.mayHaveExecuted === false,
    );
  }
});

test('refill estimates serve four waiters within one bounded window without changing capacity', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-refill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = 0;
  const waits = [];
  const gate = new AttentionFirewall('workspace', {
    directory,
    free: () => 1e9,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    clock: () => now,
    wait: (ms) => new Promise((resolve) => waits.push({ at: now + ms, resolve })),
  });
  gate.budget = 0;
  const completed = [];
  const pending = Array.from({ length: 4 }, () =>
    gate.admitObservation('workspace_diff').then(() => completed.push(now)),
  );
  await assert.rejects(gate.admitObservation('workspace_diff'), /capacity/);
  while (waits.length) {
    now = Math.min(...waits.map((w) => w.at));
    const due = waits.filter((w) => w.at <= now);
    for (const w of due) {
      waits.splice(waits.indexOf(w), 1);
      w.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all(pending);
  assert.deepEqual(completed, [50, 100, 150, 200]);
  assert.equal(gate.observations, 0);
  assert.equal(gate.budget, 0);
});

test('pressure admission retains bounded backoff and never dispatches after its deadline', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-pressure-deadline-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = 0;
  const waits = [];
  const gate = new AttentionFirewall('workspace', {
    directory,
    free: () => 0,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    clock: () => now,
    wait: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  await assert.rejects(
    gate.admitObservation('workspace_diff'),
    (error) => error.details?.code === 'RESOURCE_BUSY',
  );
  assert.deepEqual(waits, [250, 500, 1000]);
  assert.equal(now, 1750);
  assert.equal(gate.observations, 0);
  assert.equal(gate.budget, 48);
});

test('a refill wait cannot cross a completed human pause cycle', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-refill-pause-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = 0;
  const gate = new AttentionFirewall('workspace', {
    directory,
    free: () => 1e9,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    clock: () => now,
    wait: async (ms) => {
      attentionControl('pause', directory);
      attentionControl('resume', directory);
      now += ms;
    },
  });
  gate.budget = 0;
  await assert.rejects(
    gate.admitObservation('workspace_diff'),
    (error) => error.details?.pauseReason === 'generation_changed',
  );
  assert.equal(gate.observations, 0);
  assert.equal(gate.budget, 0);
});

test('a competing spender cannot extend refill admission beyond the original window', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-refill-contention-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = 0,
    checks = 0;
  const gate = new AttentionFirewall('workspace', {
    directory,
    free: () => 1e9,
    policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
    clock: () => now,
    wait: async (ms) => {
      now += ms;
      gate.budget = 0;
      gate.last = now;
      checks++;
    },
  });
  gate.budget = 0;
  await assert.rejects(
    gate.admitObservation('workspace_diff'),
    (error) => error.details?.code === 'RESOURCE_BUSY',
  );
  assert.equal(now, 1750);
  assert.equal(checks, 35);
  assert.equal(gate.observations, 0);
});
