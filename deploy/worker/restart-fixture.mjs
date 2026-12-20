// Opt-in code for one disposable, supervisor-restarted worker container only.
// No orchestration, commands, child termination or external browser state.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import {
  readFileSync,
  readdirSync,
  lstatSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  renameSync,
} from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const format = 'private-recovery-v1';
let authorized = false;
const root = '/state',
  statePath = root + '/restart-fixture.json',
  effectsPath = root + '/restart-effects.jsonl',
  interruptsPath = root + '/restart-interruptions.jsonl';
export function nextRestartStage(state) {
  if (state === null) return 1;
  if (
    state?.format !== format ||
    !Number.isSafeInteger(state.startedAt) ||
    !Number.isInteger(state.boot)
  )
    throw Error('INVALID_STATE');
  if (
    state.phase === 'pre-dispatch-interrupted' &&
    state.boot === 1 &&
    state.first?.dispatched === 0 &&
    typeof state.first.attempt === 'string' &&
    Number.isInteger(state.first.epoch)
  )
    return 2;
  if (
    state.phase === 'dispatched-interrupted' &&
    state.boot === 2 &&
    state.second?.dispatched === 1 &&
    typeof state.second.attempt === 'string' &&
    Number.isInteger(state.second.epoch)
  )
    return 3;
  throw Error('STAGE_FENCED');
}
export function effectCounts(rows) {
  const counts = { safe: 0, uncertain: 0, independent: 0 };
  for (const row of rows) {
    if (
      row?.kind !== 'effect' ||
      !Object.hasOwn(counts, row.job) ||
      typeof row.attempt !== 'string' ||
      !Number.isInteger(row.epoch)
    )
      throw Error('INVALID_LEDGER');
    counts[row.job]++;
    if (counts[row.job] > 1) throw Error('DUPLICATE_EFFECT');
  }
  return counts;
}
function privateFile(path) {
  const s = lstatSync(path);
  assert(
    s.isFile() && s.nlink === 1 && s.uid === 1000 && !(s.mode & 0o077),
    'Private fixture file required',
  );
  assert(s.size <= 65536, 'Fixture record limit');
}
function readState() {
  try {
    privateFile(statePath);
    return JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function syncDirectory() {
  const fd = openSync(root, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function save(state) {
  const temporary = root + '/restart-fixture.next';
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(state) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, statePath);
  syncDirectory();
}
function append(path, row) {
  let fd;
  try {
    privateFile(path);
    fd = openSync(path, 'a');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fd = openSync(path, 'wx', 0o600);
  }
  try {
    writeFileSync(fd, JSON.stringify(row) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectory();
}
function rows(path) {
  try {
    privateFile(path);
    const text = readFileSync(path, 'utf8');
    assert(!text || text.endsWith('\n'), 'Incomplete fixture ledger');
    return text.trim() ? text.trim().split('\n').map(JSON.parse) : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
async function guards() {
  assert(
    process.env.AGENTLANE_RESTART_FIXTURE === format,
    'Explicit private fixture opt-in required',
  );
  assert(
    process.platform === 'linux' &&
      process.getuid() === 1000 &&
      process.cwd() === '/app' &&
      process.argv.length === 2 &&
      process.argv[1] === '/app/restart-fixture.mjs',
    'Private worker invocation required',
  );
  assert(lstatSync('/.dockerenv').isFile(), 'Docker required');
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .map((line) => ({ fields: line.split(' '), text: line }));
  const mounted = (path, mode) =>
    mounts.some((row) => row.fields[4] === path && row.fields[5].split(',').includes(mode));
  assert(
    mounted('/', 'ro') && mounted('/app/restart-fixture.mjs', 'ro') && mounted('/state', 'rw'),
    'Read-only image/fixture and dedicated state mount required',
  );
  assert(
    mounts.some((row) => row.fields[4] === '/tmp' && row.text.includes(' - tmpfs ')),
    'Ephemeral tmpfs required',
  );
  for (const path of ['/state', '/tmp']) {
    const s = lstatSync(path);
    assert(
      s.isDirectory() && s.uid === 1000 && (s.mode & 0o777) === 0o700,
      'Private directories required',
    );
  }
  assert(
    Object.values(networkInterfaces())
      .flat()
      .every((row) => row.internal),
    'Network none required',
  );
  assert(
    /^0::\/$/m.test(readFileSync('/proc/self/cgroup', 'utf8')),
    'Private cgroup root required',
  );
  for (const file of ['memory.max', 'pids.max']) {
    const value = Number(readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim());
    assert(Number.isSafeInteger(value) && value > 0, 'Finite resource limit required');
  }
  const cpu = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/).map(Number);
  assert(
    cpu.length === 2 && cpu.every((n) => Number.isSafeInteger(n) && n > 0),
    'Finite CPU quota required',
  );
}
async function main() {
  const bootAt = performance.now();
  await guards();
  authorized = true;
  let state = readState(),
    stage;
  try {
    stage = nextRestartStage(state);
  } catch {
    console.log(
      JSON.stringify({
        schema: 1,
        event: 'restart-fixture',
        status: 'failed',
        code: 'STAGE_FENCED',
      }),
    );
    process.exitCode = 1;
    return;
  }
  if (!state) {
    assert(readdirSync(root).length === 0, 'Initial fixture state volume must be empty');
    state = { format, phase: 'initializing', boot: 1, startedAt: Date.now() };
    save(state);
  }
  assert(
    Date.now() >= state.startedAt && Date.now() - state.startedAt < 180000,
    'Fixture lifetime exceeded',
  );
  const { validateConfig, openFleet, submitCollection, workOnce, pressureCapacity } =
    await import('./src/platform/worker.js');
  const { launchFixture } = await import('./src/platform/isolated.js');
  const config = validateConfig({
    tenant: 'restart-fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://127.0.0.1:8080',
    directory: '/state/restart-queue',
    capacity: 2,
    paths: ['/safe', '/uncertain', '/independent'],
    leaseMs: 5000,
  });
  let fleet,
    server,
    heartbeat,
    watchdog,
    failed = false,
    report;
  const control = new AbortController(),
    observed = new Map(),
    heartbeatCounts = {};
  const emit = (value) =>
    console.log(JSON.stringify({ schema: 1, event: 'restart-fixture', stage, ...value }));
  const failure = (code) => {
    failed = true;
    control.abort();
    state = { ...state, phase: 'failed', boot: stage, failure: code };
    try {
      save(state);
    } catch {}
    emit({ status: 'failed', code });
    process.exitCode = 1;
  };
  const signal = () => failure('CANCELLED');
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  watchdog = setTimeout(() => {
    failure('WATCHDOG');
    process.exit(1);
  }, 65000);
  try {
    fleet = openFleet(config, { init: stage === 1 });
    const original = fleet.heartbeat.bind(fleet);
    fleet.heartbeat = (lease) => {
      const value = original(lease);
      observed.set(lease.id, lease);
      heartbeatCounts[lease.id] = (heartbeatCounts[lease.id] || 0) + 1;
      return value;
    };
    const submit = (id) =>
      submitCollection(fleet, config, {
        id,
        path: '/' + id,
        priority: id === 'uncertain' ? 5 : 0,
        timeoutMs: 120000,
        fields: [{ name: 'title', role: 'heading', type: 'string' }],
      });
    async function crash(code, job, phase) {
      while (performance.now() - bootAt < 11000 || !heartbeatCounts[job]) {
        control.signal.throwIfAborted();
        await delay(100);
      }
      const lease = observed.get(job);
      assert(lease, 'Live heartbeat witness required');
      const row = fleet.checked(lease);
      assert(
        row.expires > Date.now() &&
          row.state === 'running' &&
          row.dispatched === (code === 72 ? 1 : 0),
        'Interruption lease changed',
      );
      const evidence = {
        attempt: lease.attempt,
        epoch: lease.epoch,
        dispatched: row.dispatched,
        expires: row.expires,
        deadline: row.deadline,
        heartbeats: heartbeatCounts[job],
        uptimeMs: performance.now() - bootAt,
      };
      assert(code === 71 || code === 72);
      state = {
        ...state,
        phase,
        boot: stage,
        ...(code === 71 ? { first: evidence } : { second: evidence }),
      };
      save(state);
      append(interruptsPath, { kind: 'interruption', stage, code, job, ...evidence });
      emit({
        status: 'interrupted',
        exitCode: code,
        job,
        ...evidence,
        effects: effectCounts(rows(effectsPath)),
      });
      assert(process.env.AGENTLANE_RESTART_FIXTURE === format);
      process.exit(code);
    }
    async function waitExpired(id) {
      const deadline = performance.now() + 8000;
      while (fleet.status(id)?.state === 'running') {
        control.signal.throwIfAborted();
        fleet.tx(() => fleet.recover());
        if (fleet.status(id)?.state !== 'running') break;
        assert(performance.now() < deadline, 'Lease did not expire');
        await delay(100);
      }
    }
    state = {
      ...state,
      phase:
        stage === 1
          ? 'pre-dispatch-holding'
          : stage === 2
            ? 'recovering-undispatched'
            : 'recovering-dispatched',
      boot: stage,
    };
    save(state);
    emit({ status: 'started', state: state.phase, effects: effectCounts(rows(effectsPath)) });
    if (stage === 1) {
      submit('safe');
      const capacity = pressureCapacity(config);
      assert(capacity > 0, 'Pressure refused first claim');
      const lease = fleet.claim({ workerId: 'pre-dispatch-fixture', capacity });
      assert(lease?.id === 'safe');
      fleet.heartbeat(lease);
      heartbeat = setInterval(() => {
        try {
          fleet.heartbeat(lease);
        } catch {
          failure('HEARTBEAT_LOST');
        }
      }, 250);
      await crash(71, 'safe', 'pre-dispatch-interrupted');
      return;
    }
    const initial = effectCounts(rows(effectsPath));
    if (stage === 2) {
      assert(initial.safe === 0 && initial.uncertain === 0 && initial.independent === 0);
      assert(fleet.status('safe').attempt === state.first.attempt);
      await waitExpired('safe');
      assert(fleet.status('safe').state === 'queued');
    } else {
      assert(initial.safe === 1 && initial.uncertain === 1 && initial.independent === 0);
      assert(fleet.status('uncertain').attempt === state.second.attempt);
      await waitExpired('uncertain');
      assert(fleet.status('uncertain').state === 'unknown');
      assert(fleet.stats().activeCost === 1);
    }
    server = createServer((request, response) => {
      try {
        const job = request.url?.slice(1);
        assert(request.method === 'GET' && ['safe', 'uncertain', 'independent'].includes(job));
        assert(state.phase === job + '-running', 'Unexpected application request');
        const count = effectCounts(rows(effectsPath));
        assert(count[job] === 0, 'Duplicate application effect');
        const row = fleet.status(job);
        assert(row?.state === 'running' && row.dispatched === 1);
        append(effectsPath, {
          kind: 'effect',
          job,
          attempt: row.attempt,
          epoch: row.epoch,
          boot: stage,
        });
        response.setHeader('Content-Type', 'text/html');
        response.end('<link rel=icon href="data:,"><h1>Restart ' + job + '</h1>');
        emit({ status: 'receipt', job, attempt: row.attempt });
      } catch {
        failure('APPLICATION_RECEIPT_REJECTED');
        response.writeHead(500).end();
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const launch = async (options) => {
      const backend = await launchFixture({
        origin,
        stable: true,
        allowedPaths: options.allowedPaths,
        signal: options.signal,
      });
      return {
        open: async (url, ctx) => {
          const path = new URL(url).pathname;
          await backend.open(origin + path, ctx);
          if (path === '/uncertain') {
            ctx.check();
            assert(effectCounts(rows(effectsPath)).uncertain === 1);
            await crash(72, 'uncertain', 'dispatched-interrupted');
          }
        },
        read: async (ctx) => ({ ...(await backend.read(ctx)), origin: config.origin }),
        close: () => backend.close(),
      };
    };
    async function run(id) {
      state = { ...state, phase: id + '-running' };
      save(state);
      const end = performance.now() + 20000;
      for (;;) {
        control.signal.throwIfAborted();
        const result = await workOnce(fleet, config, { launch, signal: control.signal });
        if (result.worked) {
          assert(result.id === id && result.state === 'succeeded', 'Unexpected worker result');
          const value = fleet.status(id, { includePrivate: true }).result;
          assert(value?.title === 'Restart ' + id, 'Extraction mismatch');
          return;
        }
        assert(performance.now() < end, 'Pressure prevented safe progress');
        await delay(250);
      }
    }
    if (stage === 2) {
      await run('safe');
      assert(fleet.status('safe').attempt !== state.first.attempt);
      assert(effectCounts(rows(effectsPath)).safe === 1);
      submit('uncertain');
      submit('independent');
      await run('uncertain');
      throw Error('Expected second interruption');
    }
    await run('independent');
    assert.deepEqual(effectCounts(rows(effectsPath)), { safe: 1, uncertain: 1, independent: 1 });
    assert(fleet.status('uncertain').state === 'unknown');
    assert(fleet.stats().activeCost === 1);
    fleet.submit({ id: 'held-reservation', payload: {}, cost: 2 });
    assert.equal(
      fleet.claim({ workerId: 'must-not-fit', capacity: 2 }),
      null,
      'Unknown reservation was released',
    );
    fleet.submit({ id: 'revocation-probe', payload: {} });
    const probe = fleet.claim({ workerId: 'operator-probe', capacity: 2 });
    assert(probe?.id === 'revocation-probe');
    fleet.control('revoke');
    assert.throws(() => fleet.dispatched(probe), /STALE_LEASE/);
    assert.equal(fleet.claim({ workerId: 'revoked', capacity: 2 }), null);
    assert(fleet.status('uncertain').state === 'unknown');
    const interruptions = rows(interruptsPath);
    assert(
      interruptions.length === 2 && interruptions[0].code === 71 && interruptions[1].code === 72,
    );
    assert(interruptions.every((row) => row.uptimeMs >= 11000 && row.heartbeats > 0));
    assert(
      interruptions[0].attempt === state.first.attempt &&
        interruptions[0].epoch === state.first.epoch,
    );
    assert(
      interruptions[1].attempt === state.second.attempt &&
        interruptions[1].epoch === state.second.epoch,
    );
    for (const row of rows(effectsPath)) {
      const current = fleet.status(row.job);
      assert(
        row.attempt === current.attempt && row.epoch === current.epoch,
        'Receipt attempt changed',
      );
    }
    report = {
      schema: 1,
      event: 'restart-fixture',
      stage,
      status: 'verified',
      boots: 3,
      interruptions,
      effects: effectCounts(rows(effectsPath)),
      stats: fleet.stats(),
      safeDispatches: fleet.timeline('safe').filter((row) => row.state === 'dispatched').length,
      uncertainDispatches: fleet.timeline('uncertain').filter((row) => row.state === 'dispatched')
        .length,
      independentDispatches: fleet
        .timeline('independent')
        .filter((row) => row.state === 'dispatched').length,
      operatorRevoked: true,
      unknownHeld: true,
      modelCalls: 0,
    };
    assert(
      report.safeDispatches === 1 &&
        report.uncertainDispatches === 1 &&
        report.independentDispatches === 1,
    );
    state = { ...state, phase: 'validated' };
    save(state);
  } catch {
    if (!failed) failure('FIXTURE_INVARIANT_FAILED');
  } finally {
    clearInterval(heartbeat);
    control.abort();
    try {
      if (server) {
        server.closeAllConnections();
        let timer;
        try {
          await Promise.race([
            new Promise((resolve) => server.close(() => resolve())),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(Error('Close deadline')), 3000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      fleet?.close();
      if (report?.status === 'verified' && !failed) {
        state = { ...state, phase: 'complete', report };
        save(state);
        emit(report);
      }
    } catch {
      failure('TEARDOWN_FAILED');
    } finally {
      clearTimeout(watchdog);
      process.removeListener('SIGINT', signal);
      process.removeListener('SIGTERM', signal);
    }
  }
}
if (process.argv[1] === '/app/restart-fixture.mjs')
  await main().catch(() => {
    if (authorized) {
      try {
        const prior = readState();
        if (prior?.format === format)
          save({ ...prior, phase: 'failed', failure: 'ENTRY_OR_TEARDOWN_FAILED' });
      } catch {}
    }
    console.log(
      JSON.stringify({
        schema: 1,
        event: 'restart-fixture',
        status: 'failed',
        code: 'PRECONDITION_OR_STATE_FAILED',
      }),
    );
    process.exitCode = 1;
  });
