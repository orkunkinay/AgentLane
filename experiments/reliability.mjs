import { gitText } from './report-output.mjs';
import { extensionFiles } from '../scripts/extension-files.mjs';
// Reproducible synthetic MCP concurrency test. No personal Chrome/profile/credentials.
import { desktopAcceptance, observe } from './acceptance-observer.mjs';
import {
  compareCommits,
  createCommitWitness,
  writerAssignment,
} from './benchmark/commit-witness.mjs';
import { lstat, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { cpus, platform, release } from 'node:os';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { quantile } from './benchmark/statistics.mjs';
import { admissionPacer } from './benchmark/admission.mjs';
import { inputRefusalGaps } from './benchmark/admission-trace.mjs';
import { reservationOverlay } from './benchmark/reservation-overlay.mjs';
import { reservationLifetimeMs } from './benchmark/frame-reservations.mjs';
import { descendants } from './benchmark/resources.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const sourceFiles = [
  'package-lock.json',
  'src/native-host.js',
  'src/attention-control.js',
  'src/attention-drafts.js',
  'src/attention-firewall.js',
  'src/attention-pause-directory.js',
  'src/capture-queue.js',
  'src/memory-budget.js',
  'src/platform/grants.js',
  'src/platform/policy.js',
  'src/platform/roles.js',
  'src/platform/sqlite-files.js',
  'src/resource-policy.js',
  'src/stdio-transport.js',
  'experiments/acceptance-observer.mjs',
  'experiments/benchmark/admission.mjs',
  'experiments/benchmark/admission-trace.mjs',
  'experiments/benchmark/commit-witness.mjs',
  'experiments/benchmark/resources.mjs',
  'experiments/benchmark/rig.mjs',
  'experiments/benchmark/statistics.mjs',
  'experiments/benchmark/frame-reservations.mjs',
  'experiments/benchmark/input-queue.mjs',
  'experiments/benchmark/reservation-overlay.mjs',
  'experiments/reliability.mjs',
  'experiments/report-output.mjs',
  'experiments/native-host-fixture.mjs',
  'experiments/native-readiness-trace.mjs',
  'experiments/stage-fixture.mjs',
  'scripts/extension-files.mjs',
  'src/client.js',
  'src/mcp.js',
  'src/broker-store.js',
  'src/session-key.js',
  'src/framing.js',
  'src/paths.js',
  ...extensionFiles.map((file) => 'extension/' + file),
];
async function contentHash(path) {
  try {
    if (!(await lstat(path)).isFile()) return null;
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  } catch {
    return null;
  }
}
const sourceHashes = Object.fromEntries(
  await Promise.all(sourceFiles.map(async (path) => [path, await contentHash(path)])),
);
const sourceRevision = gitText(['rev-parse', 'HEAD']);
const status = sourceRevision ? gitText(['status', '--porcelain']) : null;
const sourceDirty = status === null ? null : status.length > 0;
const sdkVersion = JSON.parse(
  await readFile('node_modules/@modelcontextprotocol/sdk/package.json', 'utf8'),
).version;
const version = JSON.parse(await readFile('package.json', 'utf8')).version;
const reportPath = resolve(
  process.env.AGENTLANE_RELIABILITY_REPORT ||
    `artifacts/reliability/concurrency-${new Date().toISOString().replaceAll(':', '-')}-${process.pid}.json`,
);
const snapshot = (browserPid, clients) => {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,%cpu=,rss='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const [pid, ppid, cpuPercent, rssKiB] = line.trim().split(/\s+/).map(Number);
      return { pid, ppid, cpuPercent, rssKiB };
    });
  const owned = new Map(
    [
      ...descendants(rows, browserPid),
      ...clients.flatMap((c) => descendants(rows, c.benchmarkPid)),
    ].map((row) => [row.pid, row]),
  );
  return {
    processes: owned.size,
    rssKiB: [...owned.values()].reduce((s, r) => s + r.rssKiB, 0),
    lifetimeCpuPercent: [...owned.values()].reduce((s, r) => s + r.cpuPercent, 0),
  };
};
const physical = process.env.AGENTLANE_PHYSICAL_ACCEPTANCE === '1';
if (physical && !process.env.AGENTLANE_HEADED)
  throw Error('Physical acceptance requires visible disposable Chrome');
const counts = (process.env.AGENTLANE_COUNTS || '1,2,5,10,20').split(',').map(Number);
if (!counts.every((n) => Number.isInteger(n) && n > 0 && n <= 20))
  throw Error('Invalid concurrency counts');
const clientStart = process.env.AGENTLANE_CLIENT_START ?? 'serial';
if (!['serial', 'parallel'].includes(clientStart))
  throw Error('Client start must be serial or parallel.');
if (physical && clientStart === 'parallel')
  throw Error('Parallel client startup is a separate synthetic treatment.');
const staggerMs = Number(process.env.AGENTLANE_CLIENT_STAGGER_MS ?? 0);
if (!Number.isInteger(staggerMs) || staggerMs < 0 || staggerMs > 1000)
  throw Error('Client stagger must be a whole number from 0 to 1000 ms.');
const adaptive = process.env.AGENTLANE_ADAPTIVE_PACING === '1';
if (adaptive && (physical || staggerMs))
  throw Error('Adaptive pacing is a separate synthetic treatment.');
const adaptiveBurst = Number(process.env.AGENTLANE_ADAPTIVE_BURST ?? 40);
if (
  process.env.AGENTLANE_ADAPTIVE_BURST !== undefined &&
  (!adaptive || !Number.isInteger(adaptiveBurst) || adaptiveBurst < 3 || adaptiveBurst > 40)
)
  throw Error('Adaptive burst must be a whole number from 3 to 40 and needs adaptive pacing.');
const traceAdmission = process.env.AGENTLANE_TRACE_ADMISSION === '1';
if (traceAdmission && physical) throw Error('Admission tracing is a synthetic treatment.');
const reservationMode = process.env.AGENTLANE_RESERVATION_FIXTURE ?? '0';
if (!['0', '1', 'selective'].includes(reservationMode))
  throw Error('Reservation fixture must be 0, 1, or selective.');
const reserveInput = reservationMode !== '0';
const selective = reservationMode === 'selective';
const queueInput = process.env.AGENTLANE_INPUT_QUEUE_FIXTURE === '1';
if (queueInput && !selective) throw Error('Input queue needs selective reservation mode.');
const maxHeldCredits = Number(process.env.AGENTLANE_RESERVATION_MAX_HOLDS ?? Infinity);
if (
  process.env.AGENTLANE_RESERVATION_MAX_HOLDS !== undefined &&
  (!selective || !Number.isInteger(maxHeldCredits) || maxHeldCredits < 1 || maxHeldCredits > 48)
)
  throw Error('Reservation capacity must be an integer from 1 to 48 in selective mode.');
if (reserveInput && physical) throw Error('Reservation prototype is a synthetic treatment.');
const unheldWaitMs = Number(process.env.AGENTLANE_UNHELD_WAIT_MS ?? 0);
if (
  !Number.isInteger(unheldWaitMs) ||
  unheldWaitMs < 0 ||
  unheldWaitMs > 500 ||
  (unheldWaitMs && !selective)
)
  throw Error('Unheld wait must be a whole number from 0 to 500 ms and needs selective mode.');
const readers = Number(process.env.AGENTLANE_READER_CLIENTS ?? 0);
if (!Number.isInteger(readers) || readers < 0 || counts.some((count) => readers >= count))
  throw Error('Reader count must leave at least one writer in every cohort.');
const thinkMs = Number(process.env.AGENTLANE_THINK_MS ?? 0);
if (!Number.isInteger(thinkMs) || thinkMs < 0 || thinkMs > 5000)
  throw Error('Think time must be a whole number from 0 to 5000 ms.');
const rounds = Number(process.env.AGENTLANE_ROUNDS ?? 1);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 6)
  throw Error('Rounds must be a whole number from 1 to 6.');
if (physical && (readers || thinkMs || rounds > 1))
  throw Error('Multiple rounds, mixed readers and think time are synthetic treatments.');
if (physical && process.env.AGENTLANE_ACTIVITIES !== undefined)
  throw Error('Activity selection is only available for synthetic workloads.');
const scenarioGapMs = Number(process.env.AGENTLANE_SCENARIO_GAP_MS ?? 0);
if (
  !Number.isInteger(scenarioGapMs) ||
  scenarioGapMs < 0 ||
  scenarioGapMs > 10000 ||
  (physical && scenarioGapMs)
)
  throw Error('Scenario gap must be a whole number from 0 to 10000 ms and is synthetic only.');
const activities = (process.env.AGENTLANE_ACTIVITIES ?? 'idle,renderer-active').split(',');
if (
  activities.length > 2 ||
  !activities.every((activity) => ['idle', 'renderer-active'].includes(activity))
)
  throw Error('Choose one or two synthetic activities from idle and renderer-active.');
const scenarios = counts.flatMap((agents) =>
  (physical ? ['physical-unattested'] : activities).map((activity) => ({ agents, activity })),
);
const fixture = `<!doctype html><style>body{margin:0;font:24px system-ui}input{position:absolute;left:40px;top:60px;width:600px;height:40px}button{position:absolute;left:40px;top:140px;width:180px;height:50px}</style><input><button onclick="fetch('/commit',{method:'POST',body:JSON.stringify([location.pathname,document.querySelector('input').value])}).then(()=>document.querySelector('button').textContent='Saved')">Save</button>`;
const commitDelayMs = Number(process.env.AGENTLANE_FIXTURE_COMMIT_DELAY_MS ?? 0);
if (
  !Number.isInteger(commitDelayMs) ||
  commitDelayMs < 0 ||
  commitDelayMs > 5000 ||
  (physical && commitDelayMs)
)
  throw Error('Commit delay must be a whole number from 0 to 5000 ms and is synthetic only.');
const witness = createCommitWitness(fixture, commitDelayMs);
const { server, commits } = witness;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const results = [];
const plannedReceipts = [];
let rig, sourceRoot, resourceSamplerSha256, runFailure;
let lastStart = 0,
  lastExpected;
try {
  if (reserveInput)
    sourceRoot = await reservationOverlay(process.cwd(), { selective, maxHeldCredits, queueInput });
  resourceSamplerSha256 = await contentHash(
    join(sourceRoot ?? '.', 'artifacts/native/resource-sample'),
  );
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 60000,
    headed: Boolean(process.env.AGENTLANE_HEADED),
    traceAdmission,
    recordExtension: true,
    resourceMode: process.env.AGENTLANE_RESOURCE_MODE,
    sourceRoot,
  });
  await rig.call('close');
  const humanSelection = await rig.worker.evaluate(
    async (humanWindow) =>
      (await chrome.tabs.query({ windowId: humanWindow, active: true })).map((t) => t.id),
    rig.metadata.humanWindow,
  );
  await rig.human2.locator('input').fill('human-preserved');
  if (physical && process.env.AGENTLANE_WAIT_FOR_OPERATOR === '1') {
    await new Promise((yes, no) => {
      const timer = setTimeout(() => {
        process.off('SIGUSR2', start);
        no(Error('Physical operator did not start the workload.'));
      }, 300000);
      function start() {
        clearTimeout(timer);
        yes();
      }
      process.once('SIGUSR2', start);
      console.log('Waiting for operator; signal SIGUSR2 to workload PID ' + process.pid);
    });
  }
  for (const { agents: count, activity } of scenarios) {
    // Keep the same browser, broker and policy. Only the inter-scenario
    // interval changes. Never include this delay in the next startup.
    const gapStart = performance.now();
    const waitForRefill = scenarioGapMs && results.length > 0;
    if (waitForRefill) await delay(scenarioGapMs);
    const gapBeforeMs = waitForRefill ? performance.now() - gapStart : 0;
    const clients = [];
    const scheduled = new AbortController();
    const pacer =
      adaptive &&
      admissionPacer({
        conserve: process.env.AGENTLANE_RESOURCE_MODE === 'conserve',
        capacity: adaptiveBurst,
        signal: scheduled.signal,
      });
    let observation, stopObserver, resourcesBefore, failure;
    let readerScreenshots = 0;
    let completedReaders = 0;
    const readerLatencies = [];
    const writerInputLatencies = [];
    const latencies = [];
    const observationLatencies = [];
    const setupStages = {};
    const clientTimings = Array.from({ length: count }, (_, client) => ({
      client,
      observations: [],
    }));
    const timingFor = new Map();
    let workloadStart, workloadMs;
    let unheldCaptures = 0;
    let unheldWaits = 0;
    const progress = Array.from({ length: count }, (_, client) => ({
      client,
      role: client < readers ? 'reader' : 'writer',
      roundsCompleted: 0,
      longestRoundMs: 0,
    }));
    const activeRoundStarts = new Map();
    const progressMetrics = () => {
      if (rounds === 1) return {};
      const now = performance.now();
      return {
        rounds,
        progress: progress.map((entry) => {
          const began = activeRoundStarts.get(entry.client);
          return began === undefined ? { ...entry } : { ...entry, unfinishedRoundMs: now - began };
        }),
      };
    };
    const cohort = results.length;
    const assignment = (client, round) => writerAssignment(cohort, client, round);
    const payload = (client, round) => assignment(client, round).text;
    const readerMetrics = () =>
      readers
        ? {
            readers,
            readerScreenshots,
            completedReaders,
            readerScreenshotP95Ms: quantile(readerLatencies, 0.95),
          }
        : {};
    const fallbackMetrics = () => (selective ? { unheldCaptures, unheldWaits } : {});
    const latencyMetrics = () => ({
      ...(scenarioGapMs ? { gapBeforeMs } : {}),
      setupMs: workloadStart === undefined ? null : workloadStart - start,
      setupStages,
      clientTimings,
      workloadMs: workloadMs ?? null,
      observationSamples: [...observationLatencies].sort((a, b) => a - b),
      observationP50Ms: quantile(observationLatencies, 0.5),
      observationP95Ms: quantile(observationLatencies, 0.95),
      screenshotSamples: [...latencies].sort((a, b) => a - b),
      screenshotP50Ms: quantile(latencies, 0.5),
      screenshotP95Ms: quantile(latencies, 0.95),
      writerInputSamples: [...writerInputLatencies].sort((a, b) => a - b),
      writerInputs: writerInputLatencies.length,
      writerInputP50Ms: quantile(writerInputLatencies, 0.5),
      writerInputP95Ms: quantile(writerInputLatencies, 0.95),
    });
    const before = commits.length;
    lastStart = before;
    const writes = progress
      .filter(({ role }) => role === 'writer')
      .flatMap(({ client }) =>
        Array.from({ length: rounds }, (_, round) => assignment(client, round)),
      );
    const expected = writes.map((write) => write.receipt);
    plannedReceipts.push(...expected);
    lastExpected = expected;
    const start = performance.now();
    try {
      stopObserver = await observe();
      const connect = async (i) => {
        const began = performance.now();
        const c = new Client({ name: 'reliability-' + i, version: '1.0' });
        const t = new StdioClientTransport({
          command: process.execPath,
          args: [resolve(sourceRoot ?? '.', 'src/mcp.js')],
          env: { AGENTLANE_STATE_DIR: rig.bridgeState },
        });
        clients[i] = c;
        timingFor.set(c, clientTimings[i]);
        await c.connect(t);
        clientTimings[i].connectMs = performance.now() - began;
        c.benchmarkPid = t.pid;
      };
      const connectStart = performance.now();
      if (clientStart === 'parallel') {
        // Wait for every attempted connection so failure cleanup also owns late arrivals.
        const starts = await Promise.allSettled(clientTimings.map(({ client }) => connect(client)));
        const rejected = starts.find((result) => result.status === 'rejected');
        if (rejected) throw rejected.reason;
      } else {
        for (let i = 0; i < count; i++) await connect(i);
      }
      const sampleStart = performance.now();
      setupStages.connectAllMs = sampleStart - connectStart;
      resourcesBefore = snapshot(rig.browserPid, clients);
      setupStages.sampleMs = performance.now() - sampleStart;
      const call = async (c, op, args = {}) => {
        const begin = performance.now();
        const r = await c.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
          timeout: 60000,
        });
        if (r.isError) {
          const { code, retrySafe, mayHaveExecuted, resource } = r.structuredContent ?? {};
          throw Object.assign(Error(r.content?.[0]?.text || 'Tool error'), {
            operation: op,
            code,
            retrySafe,
            mayHaveExecuted,
            resource,
          });
        }
        const result =
          op === 'screenshot' ? JSON.parse(r.content[1].text) : JSON.parse(r.content[0].text);
        const latencyMs = performance.now() - begin;
        if (op === 'screenshot') latencies.push(latencyMs);
        if (op === 'click' || op === 'type') writerInputLatencies.push(latencyMs);
        return { ...result, latencyMs };
      };
      const openStart = performance.now();
      await Promise.all(
        clients.map(async (c, i) => {
          const began = performance.now();
          if (pacer) await pacer.reserve(1);
          await call(c, 'open', { url: origin + assignment(i, 0).path });
          clientTimings[i].openMs = performance.now() - began;
        }),
      );
      setupStages.openAllMs = performance.now() - openStart;
      if (!physical) await rig.human2.locator('input').fill('human-preserved');
      const humanWork =
        activity === 'renderer-active'
          ? rig.human2
              .evaluate(async () => {
                window.benchmarkStop = false;
                let cycles = 0;
                const deadline = Date.now() + 60000;
                while (!window.benchmarkStop && Date.now() < deadline) {
                  document.querySelector('input').value = 'human-' + cycles++;
                  await new Promise((r) => setTimeout(r, 20));
                }
                return { cycles, value: document.querySelector('input').value };
              })
              .catch(() => ({ cycles: 0, value: null }))
          : Promise.resolve({ cycles: 0, value: 'human-preserved' });
      // The writers click, type and submit distinct values. Readers collect the
      // same number of screenshots without touching the record.
      const shot = async (c, willUseInput = true) => {
        // Start before reserving credits so pacing and safe read retries
        // remain visible even if they shorten the final MCP call.
        const requested = performance.now();
        const hint = selective && willUseInput && thinkMs < reservationLifetimeMs;
        const capture = () => call(c, 'screenshot', hint ? { benchmarkReserveInput: true } : {});
        const result = await (pacer ? pacer.observe(capture, willUseInput ? 3 : 2) : capture());
        const ms = performance.now() - requested;
        observationLatencies.push(ms);
        timingFor.get(c).observations.push({ ms, attempts: result.captureAttempts });
        return result;
      };
      const frameForInput = async (c) => {
        const { frame, benchmarkInputHeld } = await shot(c);
        let waitMs = thinkMs;
        if (selective) {
          assert.equal(typeof benchmarkInputHeld, 'boolean');
          if (!benchmarkInputHeld) {
            unheldCaptures++;
            if (unheldWaitMs > thinkMs) {
              unheldWaits++;
              waitMs = unheldWaitMs;
            }
          }
        }
        if (waitMs) await delay(waitMs, undefined, { signal: scheduled.signal });
        return frame;
      };
      const writeRound = async (c, i, round) => {
        if (round) {
          if (pacer) await pacer.reserve(1);
          await call(c, 'navigate', { url: origin + assignment(i, round).path });
        }
        await call(c, 'click', { frame: await frameForInput(c), x: 130, y: 80 });
        await call(c, 'type', { frame: await frameForInput(c), text: payload(i, round) });
        await call(c, 'click', { frame: await frameForInput(c), x: 120, y: 160 });
        await shot(c, false); // settle the acknowledged click; never replay it
      };
      const readRound = async (c) => {
        for (let observation = 0; observation < 4; observation++) {
          const { latencyMs } = await shot(c, false);
          readerLatencies.push(latencyMs);
          readerScreenshots++;
        }
      };
      workloadStart = performance.now();
      await Promise.all(
        clients.map(async (c, i) => {
          if (i && staggerMs) await delay(i * staggerMs, undefined, { signal: scheduled.signal });
          const clientProgress = progress[i];
          for (let round = 0; round < rounds; round++) {
            const began = performance.now();
            activeRoundStarts.set(i, began);
            if (i < readers) await readRound(c);
            else await writeRound(c, i, round);
            activeRoundStarts.delete(i);
            clientProgress.roundsCompleted++;
            clientProgress.longestRoundMs = Math.max(
              clientProgress.longestRoundMs,
              performance.now() - began,
            );
          }
          if (i < readers) completedReaders++;
        }),
      );
      workloadMs = performance.now() - workloadStart;
      assert.equal(observationLatencies.length, count * rounds * 4);
      assert.equal(latencies.length, observationLatencies.length);
      assert.equal(writerInputLatencies.length, expected.length * 3);
      if (activity === 'renderer-active')
        await rig.human2.evaluate(() => {
          window.benchmarkStop = true;
        });
      const humanResult = await humanWork;
      if (activity === 'renderer-active') assert(humanResult.cycles > 0);
      const resourcesAfter = snapshot(rig.browserPid, clients);
      assert.deepEqual(
        compareCommits(expected, commits.slice(before)),
        { missing: 0, duplicate: 0, unexpected: 0 },
        'missing, duplicate or unexpected side effects at verification',
      );
      let sentinelCheck;
      if (!physical) {
        const humanState = await rig.worker.evaluate(async (humanWindow) => {
          const tabs = await chrome.tabs.query({ windowId: humanWindow, active: true });
          return tabs.map((t) => t.id);
        }, rig.metadata.humanWindow);
        assert.deepEqual(humanState, humanSelection);
        assert.equal(await rig.human2.locator('input').inputValue(), humanResult.value);
      } else {
        // Only a verdict leaves the synthetic document. Never read text after a human navigates away.
        sentinelCheck = await rig.human2
          .evaluate(
            ({ url, expected }) => {
              if (location.href !== url) return 'unavailable';
              const field = document.querySelector('input');
              if (!field) return 'unavailable';
              return expected.some((s) => field.value.includes(s)) ? 'contaminated' : 'clear';
            },
            { url: origin + '/human-two', expected: writes.map((write) => write.text) },
          )
          .catch(() => 'unavailable');
        assert.notEqual(sentinelCheck, 'contaminated', 'Agent sentinel appeared in human fixture');
      }
      await Promise.all(clients.map((c) => call(c, 'close')));
      assert.equal(await rig.worker.evaluate(() => globalThis.benchLane.sessions.size), 0);
      observation = await stopObserver();
      results.push({
        agents: count,
        ...readerMetrics(),
        ...fallbackMetrics(),
        ...latencyMetrics(),
        ...progressMetrics(),
        activity,
        simulatedHumanCycles: humanResult.cycles,
        ...(physical ? { humanFixtureSentinelCheck: sentinelCheck } : {}),
        humanAcceptance: physical
          ? 'operator attestation and causal review required; counts alone do not attribute changes'
          : activity === 'renderer-active'
            ? 'renderer surrogate'
            : 'idle human fixture',
        desktopAcceptance: desktopAcceptance(observation, physical),
        ...(observation ? { desktopObservation: observation } : {}),
        resourcesBefore,
        resourcesAfter,
        ok: true,
        sideEffects: commits.length - before,
        durationMs: performance.now() - start,
        ...(pacer ? { admission: pacer.stats() } : {}),
      });
      console.log(JSON.stringify(results.at(-1)));
    } catch (error) {
      observation ??= stopObserver ? await stopObserver() : { failure: error.message };
      failure = {
        desktopAcceptance: desktopAcceptance(observation, physical),
        ...(observation ? { desktopObservation: observation } : {}),
        agents: count,
        ...readerMetrics(),
        ...fallbackMetrics(),
        ...latencyMetrics(),
        ...progressMetrics(),
        activity,
        ok: false,
        sideEffects: commits.length - before,
        durationMs: performance.now() - start,
        ...(resourcesBefore ? { resourcesBefore } : {}),
        failure: {
          operation: error.operation || 'assertion',
          message: error.message,
          code: error.code,
          retrySafe: error.retrySafe,
          mayHaveExecuted: error.mayHaveExecuted,
          resource: error.resource,
        },
      };
      results.push(failure);
      throw error;
    } finally {
      scheduled.abort();
      await Promise.allSettled(clients.map((c) => c.close()));
      if (failure) {
        failure.sideEffectsAtClientClose = commits.length - before;
        Object.assign(failure, readerMetrics(), fallbackMetrics(), latencyMetrics());
        if (rounds > 1) failure.progressAtClientClose = progressMetrics().progress;
        if (pacer) failure.admission = pacer.stats();
      }
      if (!observation) await stopObserver?.();
    }
  }
} catch (error) {
  // A missing or invalid bundle can fail before any browser metadata exists.
  // Keep setup failures in the denominator without recording private paths.
  const code = error.code ?? error.name;
  runFailure = {
    phase: results.some((row) => !row.ok) ? 'scenario' : 'setup',
    code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'UNCLASSIFIED',
  };
  throw error;
} finally {
  try {
    let admissionTrace, reservationEvents, effects;
    try {
      admissionTrace =
        rig && traceAdmission
          ? (await readFile(rig.admissionTrace, 'utf8'))
              .trim()
              .split('\n')
              .filter(Boolean)
              .map(JSON.parse)
          : undefined;
      reservationEvents =
        rig && reserveInput
          ? (
              await readFile(join(rig.bridgeState, 'reservations.jsonl'), 'utf8').catch((error) => {
                if (error.code === 'ENOENT') return '';
                throw error;
              })
            )
              .trim()
              .split('\n')
              .filter(Boolean)
              .map(JSON.parse)
          : undefined;
    } finally {
      try {
        await rig?.close();
      } finally {
        effects = await witness.close();
      }
    }
    const last = results.at(-1);
    if (last) {
      last.sideEffectsAtServerClose = commits.length - lastStart;
      last.effectCheckAtServerClose = compareCommits(lastExpected, commits.slice(lastStart));
    }
    const effectCheckAtServerClose = compareCommits(plannedReceipts, commits);
    const mismatch =
      !runFailure &&
      (Object.values(effectCheckAtServerClose).some((count) => count !== 0) ||
        effects.rejectedRequests !== 0 ||
        effects.authenticatedRequests !== commits.length ||
        commits.length !== results.reduce((sum, row) => sum + (row.agents - readers) * rounds, 0));
    if (mismatch) runFailure = { phase: 'verification', code: 'EFFECT_MISMATCH' };
    await mkdir(dirname(reportPath), { recursive: true, mode: 0o700 });
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          schema: 5,
          status: runFailure ? 'failed' : 'passed',
          failure: runFailure,
          sourceRevision,
          sourceDirty,
          sourceHashes,
          nodeVersion: process.versions.node,
          sdkVersion,
          packageVersion: version,
          extensionVersion: rig?.metadata.extension.version ?? null,
          testedExtension: rig?.metadata.extension ?? null,
          resourceSamplerSha256,
          requestedResourceMode: process.env.AGENTLANE_RESOURCE_MODE ?? 'balanced',
          clientStart,
          clientStaggerMs: staggerMs,
          ...(scenarioGapMs ? { scenarioGapMs } : {}),
          adaptivePacing: adaptive,
          ...(adaptive ? { adaptiveBurst } : {}),
          ...(reserveInput ? { reservationMode } : {}),
          ...(queueInput ? { queueInput } : {}),
          ...(Number.isFinite(maxHeldCredits) ? { maxHeldCredits } : {}),
          ...(unheldWaitMs ? { unheldWaitMs } : {}),
          ...(thinkMs ? { thinkMs } : {}),
          ...(rounds > 1 ? { rounds } : {}),
          admissionTrace,
          reservationEvents,
          ...(admissionTrace ? { inputRefusalGaps: inputRefusalGaps(admissionTrace) } : {}),
          trialsPerScenario: 1,
          ...effects,
          effectCheckAtServerClose,
          commitDelayMs,
          resourceCaveat:
            'Two snapshots of owned browser/native/MCP processes; summed RSS may double-count shared pages; CPU is lifetime average, not interval utilization.',
          statisticalCaveat:
            'Descriptive smoke matrix; screenshots within a scenario are correlated, not independent trials.',
          os: platform(),
          release: release(),
          cpu: cpus()[0].model,
          browser: rig?.metadata.browserVersion ?? null,
          mode: process.env.AGENTLANE_HEADED ? 'headed' : 'headless',
          physicalInput: 'not measured',
          baselineComparisons: 'not measured',
          results,
          unattempted: scenarios.slice(results.length),
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.error('Reliability report: ' + reportPath);
    if (mismatch) throw Error('Server effects changed or requests were rejected during the trial.');
  } finally {
    if (sourceRoot) await rm(sourceRoot, { recursive: true, force: true });
  }
}
