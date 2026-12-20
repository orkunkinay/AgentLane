// Feed this file on stdin inside one fresh, bounded disposable worker container.
// This harness never contacts external sites or changes container/host controls.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function classifyCapacity({
  capacity,
  expected,
  verified,
  peak,
  deadline,
  pressureEvents,
  unknown,
  failed,
  telemetryComplete = true,
}) {
  if (unknown || failed) return 'failed';
  if (verified !== expected)
    return deadline && pressureEvents ? 'pressure-constrained' : 'incomplete';
  if (!telemetryComplete) return 'telemetry-incomplete';
  if (capacity === 2 && peak < 2)
    return pressureEvents ? 'pressure-constrained' : 'capacity-not-realized';
  return 'verified';
}
async function kernelSample() {
  const number = async (file) => {
    try {
      const text = (await readFile('/sys/fs/cgroup/' + file, 'utf8')).trim();
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) return null;
      return Number(text);
    } catch {
      return null;
    }
  };
  const counters = async (file) => {
    try {
      const rows = (await readFile('/sys/fs/cgroup/' + file, 'utf8')).trim().split('\n');
      const result = {};
      for (const row of rows) {
        const pair = row.split(/\s+/);
        if (pair.length !== 2 || !/^\d+$/.test(pair[1]) || !Number.isSafeInteger(Number(pair[1])))
          return null;
        result[pair[0]] = Number(pair[1]);
      }
      return result;
    } catch {
      return null;
    }
  };
  const [memoryCurrent, memoryPeak, pids, cpu, memoryEvents] = await Promise.all([
    number('memory.current'),
    number('memory.peak'),
    number('pids.current'),
    counters('cpu.stat'),
    counters('memory.events'),
  ]);
  return { memoryCurrent, memoryPeak, pids, cpu, memoryEvents };
}
const delta = (after, before) => {
  if (!after || !before) return null;
  return Object.fromEntries(
    Object.keys(before)
      .filter((k) => Number.isFinite(after[k]))
      .map((k) => [k, after[k] - before[k]]),
  );
};
async function main() {
  const capacity = Number(process.argv[2]);
  assert([1, 2].includes(capacity) && process.argv.length === 3, 'Choose arm 1 or 2');
  assert(
    process.platform === 'linux' && process.getuid() === 1000 && process.cwd() === '/app',
    'Disposable non-root worker required',
  );
  assert((await stat('/.dockerenv')).isFile(), 'Disposable Docker container required');
  const mounts = (await readFile('/proc/self/mountinfo', 'utf8')).split('\n');
  assert(
    mounts.some((line) => {
      const f = line.split(' ');
      return f[4] === '/' && f[5].split(',').includes('ro');
    }),
    'Read-only container root required',
  );
  assert(
    mounts.some((line) => line.split(' ')[4] === '/tmp' && line.includes(' - tmpfs ')),
    'Fresh /tmp tmpfs required',
  );
  assert(
    Object.values(networkInterfaces())
      .flat()
      .every((row) => row.internal),
    'Loopback-only network required',
  );
  assert(
    /^0::\/$/m.test(await readFile('/proc/self/cgroup', 'utf8')),
    'Private cgroup root required for accounting',
  );
  const memoryLimit = Number((await readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim());
  const pidLimit = Number((await readFile('/sys/fs/cgroup/pids.max', 'utf8')).trim());
  const quota = (await readFile('/sys/fs/cgroup/cpu.max', 'utf8')).trim().split(/\s+/).map(Number);
  assert(
    Number.isSafeInteger(memoryLimit) &&
      memoryLimit > 0 &&
      Number.isSafeInteger(pidLimit) &&
      pidLimit > 0 &&
      quota.length === 2 &&
      quota.every((n) => Number.isSafeInteger(n) && n > 0),
    'Finite cgroup memory CPU and PID limits required',
  );
  const { launchFixture } = await import('./src/platform/isolated.js');
  const { validateConfig, openFleet, submitCollection, workOnce, pressureCapacity } =
    await import('./src/platform/worker.js');
  const { createPoolRunner } = await import('./src/platform/pool.js');
  const { cgroupPressure } = await import('./src/platform/pressure.js');
  const directory = await mkdtemp('/tmp/al-capacity-');
  const paths = Array.from({ length: 8 }, (_, i) => '/job' + i),
    ledger = new Map(),
    denied = { count: 0 };
  const server = createServer((request, response) => {
    const index = paths.indexOf(request.url);
    if (request.method !== 'GET' || index < 0) {
      denied.count++;
      response.writeHead(403).end();
      return;
    }
    ledger.set(request.url, (ledger.get(request.url) || 0) + 1);
    response.setHeader('Content-Type', 'text/html');
    response.end(
      `<h1>Capacity fixture ${index}</h1><p id=value>Loading</p><script>setTimeout(()=>document.getElementById('value').textContent='${index * 7 + 3}',${250 + (index % 3) * 100})</script>`,
    );
  });
  const controller = new AbortController();
  let deadline = false,
    live = 0,
    peak = 0,
    opened = 0,
    closed = 0,
    pressureEvents = 0,
    firstCompletion = null,
    lastCompletion = null;
  const jobs = [],
    samples = [];
  const seen = new Set();
  let fleet,
    tick,
    sampling = false,
    report,
    abortListener;
  const start = performance.now(),
    startCpu = process.cpuUsage();
  let before;
  const timer = setTimeout(() => {
    deadline = true;
    controller.abort();
  }, 90000);
  const sample = async () => {
    if (sampling || samples.length >= 1000) return;
    sampling = true;
    try {
      const resource = await kernelSample(),
        pressure = cgroupPressure();
      samples.push({
        elapsedMs: performance.now() - start,
        ...resource,
        pressure,
        admitted: pressureCapacity(config, pressure),
        reserved: fleet.stats().activeCost,
        confirmedLiveBrowsers: live,
      });
    } finally {
      sampling = false;
    }
  };
  let config;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    config = validateConfig({
      tenant: 'capacity-fixture',
      origin: 'https://www.wikipedia.org',
      proxy: 'http://127.0.0.1:8080',
      directory: join(directory, 'queue'),
      capacity,
      paths,
      leaseMs: 10000,
    });
    fleet = openFleet(config, { init: true });
    for (let i = 0; i < 8; i++)
      submitCollection(fleet, config, {
        id: 'job' + i,
        path: paths[i],
        timeoutMs: 30000,
        fields: [
          { name: 'title', role: 'heading', type: 'string' },
          { name: 'value', role: 'text', type: 'number' },
        ],
      });
    before = await kernelSample();
    await sample();
    let sampleFailure = false;
    tick = setInterval(() => {
      void sample().catch(() => {
        sampleFailure = true;
        controller.abort();
      });
    }, 100);
    const launch = async (options) => {
      const backend = await launchFixture({
        origin,
        stable: true,
        allowedPaths: options.allowedPaths,
        signal: options.signal,
      });
      live++;
      opened++;
      peak = Math.max(peak, live);
      let closePromise;
      return {
        open: (url, ctx) => backend.open(origin + new URL(url).pathname, ctx),
        read: async (ctx) => ({ ...(await backend.read(ctx)), origin: config.origin }),
        close: () => {
          if (!closePromise)
            closePromise = backend.close().then(() => {
              live--;
              closed++;
            });
          return closePromise;
        },
      };
    };
    abortListener = () => controller.abort();
    process.once('SIGINT', abortListener);
    process.once('SIGTERM', abortListener);
    await createPoolRunner((f, c, options) => workOnce(f, c, { ...options, launch }))(
      fleet,
      config,
      {
        signal: controller.signal,
        onEvent(event) {
          if (event.type === 'pressure') pressureEvents++;
          if (event.type !== 'settled') return;
          const now = Date.now(),
            elapsedMs = performance.now() - start,
            index = Number(event.id.slice(3)),
            state = fleet.status(event.id, { includePrivate: true });
          assert(
            /^job[0-7]$/.test(event.id) && !seen.has(event.id),
            'Unexpected duplicate completion',
          );
          seen.add(event.id);
          const expected = { title: 'Capacity fixture ' + index, value: index * 7 + 3 };
          const timeline = fleet.timeline(event.id);
          const dispatches = timeline.filter((row) => row.state === 'dispatched').length;
          const verified =
            dispatches === 1 &&
            state.state === 'succeeded' &&
            isDeepStrictEqual(state.result, expected) &&
            ledger.get(paths[index]) === 1;
          const claimed = timeline.find((row) => row.state === 'running')?.time;
          jobs.push({
            id: event.id,
            state: event.state,
            verified,
            queueMs: claimed === undefined ? null : claimed - state.created,
            serviceMs: claimed === undefined ? null : now - claimed,
            totalMs: now - state.created,
            completionMs: elapsedMs,
            requests: ledger.get(paths[index]) || 0,
            dispatches,
          });
          firstCompletion ??= elapsedMs;
          lastCompletion = elapsedMs;
          if (!verified || jobs.length === 8) controller.abort();
        },
      },
    );
    clearInterval(tick);
    while (sampling) await new Promise((resolve) => setTimeout(resolve, 5));
    await sample();
    const after = await kernelSample(),
      stats = fleet.stats(),
      verified = jobs.filter((j) => j.verified).length;
    const status = classifyCapacity({
      capacity,
      expected: 8,
      verified,
      peak,
      deadline,
      pressureEvents,
      unknown: stats.states.unknown || 0,
      failed: stats.states.failed || 0,
      telemetryComplete: [before, after].every(
        (row) =>
          row.memoryCurrent !== null &&
          row.memoryPeak !== null &&
          row.pids !== null &&
          Number.isFinite(row.cpu?.usage_usec) &&
          Number.isFinite(row.memoryEvents?.oom_kill),
      ),
    });
    const elapsedMs = performance.now() - start;
    const duplicates = Array.from(ledger.values()).filter((n) => n !== 1).length;
    report = {
      schema: 1,
      event: 'pool-capacity',
      capacity,
      budgets: { memoryBytes: memoryLimit, cpuQuota: quota[0] / quota[1], pids: pidLimit },
      status,
      expected: 8,
      verified,
      elapsedMs,
      firstCompletionMs: firstCompletion,
      lastCompletionMs: lastCompletion,
      verifiedJobsPerMinute: verified / (elapsedMs / 60000),
      peakConfirmedBrowsers: peak,
      openedBrowsers: opened,
      closedBrowsers: closed,
      confirmedLiveBrowsers: live,
      overlapObserved: peak >= 2,
      pressureEvents,
      deadline,
      sampleFailure,
      deniedRequests: denied.count,
      mainRequests: Array.from(ledger.values()).reduce((a, b) => a + b, 0),
      duplicatePaths: duplicates,
      jobs,
      samples,
      cgroupBefore: before,
      cgroupAfter: after,
      cgroupCpuDelta: delta(after.cpu, before.cpu),
      cgroupMemoryEventDelta: delta(after.memoryEvents, before.memoryEvents),
      controllerCpuMicroseconds: process.cpuUsage(startCpu),
      stats,
      modelCalls: 0,
      externalRequests: 0,
      limits: [
        'single arm; pair with same immutable image/resources and counterbalanced independent containers',
        'loopback fixture adapter; production proxy not exercised',
        'samples can miss transient peaks; memory.peak includes container setup',
        'admission unchanged; actual overlap may be infeasible',
        'no model inference or physical human-input measurement',
      ],
    };
    assert(
      !sampleFailure && peak <= capacity && live === 0 && opened === closed && duplicates === 0,
      'Capacity or cleanup invariant failed',
    );
    assert(
      Object.values(report.cgroupMemoryEventDelta || {}).every((n) => n >= 0),
      'Accounting reset',
    );
    assert(!(report.cgroupMemoryEventDelta?.oom_kill > 0), 'OOM kill during capacity trial');
    process.exitCode = status === 'verified' ? 0 : 2;
  } catch (error) {
    controller.abort();
    report = {
      ...(report || {}),
      schema: 1,
      event: 'pool-capacity',
      capacity,
      status: 'failed',
      errorCode: ['BROWSER_CLEANUP_FAILED', 'BROWSER_LAUNCH_FAILED'].includes(error?.code)
        ? error.code
        : 'CAPACITY_FIXTURE_FAILED',
      confirmedLiveBrowsers: live,
      openedBrowsers: opened,
      closedBrowsers: closed,
      jobs,
      samples,
      mainRequests: Array.from(ledger.values()).reduce((a, b) => a + b, 0),
      duplicatePaths: Array.from(ledger.values()).filter((n) => n !== 1).length,
      pressureEvents,
      deadline,
    };
    process.exitCode = 1;
  } finally {
    controller.abort();
    clearTimeout(timer);
    clearInterval(tick);
    while (sampling) await new Promise((resolve) => setTimeout(resolve, 5));
    let cleanupComplete = false;
    try {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
      fleet?.close();
      await rm(directory, { recursive: true, force: true });
      cleanupComplete = live === 0 && opened === closed;
    } catch {
      report = {
        ...(report || {}),
        schema: 1,
        event: 'pool-capacity',
        capacity,
        status: 'failed',
        errorCode: 'CAPACITY_TEARDOWN_FAILED',
      };
      process.exitCode = 1;
    }
    if (report) report.cleanupComplete = cleanupComplete;
    if (abortListener) {
      process.removeListener('SIGINT', abortListener);
      process.removeListener('SIGTERM', abortListener);
    }
  }
  console.log(JSON.stringify(report));
}
if (process.argv[1] === '-') {
  const watchdog = setTimeout(() => {
    console.log(
      JSON.stringify({
        schema: 1,
        event: 'pool-capacity',
        capacity: Number(process.argv[2]),
        status: 'teardown-timeout',
        cleanupComplete: false,
      }),
    );
    process.exit(1);
  }, 110000);
  try {
    await main();
  } catch {
    console.log(
      JSON.stringify({ schema: 1, event: 'pool-capacity', status: 'precondition-failed' }),
    );
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
  }
}
