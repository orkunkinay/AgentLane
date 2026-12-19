import http from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { launchFixture } from '../src/platform/isolated.js';
import { validateConfig, openFleet, submitCollection, workOnce } from '../src/platform/worker.js';
const root = mkdtempSync(join(tmpdir(), 'agentlane-fleet-soak-'));
const requests = new Map();
const server = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  if (!/^\/job\d+$|^\/crash$|^\/deadline$/.test(path)) {
    res.writeHead(404).end();
    return;
  }
  requests.set(path, (requests.get(path) || 0) + 1);
  const n = Number(path.slice(4)) || 0;
  res.setHeader('Content-Type', 'text/html');
  res.end(
    `<h1>Fixture ${n}</h1><p id=value>Loading</p><script>setTimeout(()=>document.getElementById('value').textContent='${n * 7 + 3}',${path === '/deadline' ? 10000 : 100 + (n % 5) * 75})</script>`,
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const paths = Array.from({ length: 32 }, (_, i) => `/job${i}`);
const config = validateConfig({
  tenant: 'soak',
  origin: 'https://www.wikipedia.org',
  proxy: 'http://egress:8080',
  directory: join(root, 'queue'),
  capacity: 2,
  paths: [...paths, '/crash', '/deadline'],
});
let fleet = openFleet(config, { init: true });
let active = 0,
  peak = 0,
  peakBrowserRssKiB = 0,
  peakBrowserCpuPercent = 0,
  samples = 0;
const latencies = [];
function sample() {
  try {
    const lines = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,pcpu='], {
      encoding: 'utf8',
      timeout: 1000,
    })
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number));
    const descendants = new Set([process.pid]);
    for (let pass = 0; pass < 8; pass++)
      for (const [pid, ppid] of lines) if (descendants.has(ppid)) descendants.add(pid);
    const owned = lines.filter(([pid]) => pid !== process.pid && descendants.has(pid));
    peakBrowserRssKiB = Math.max(
      peakBrowserRssKiB,
      owned.reduce((n, r) => n + r[2], 0),
    );
    peakBrowserCpuPercent = Math.max(
      peakBrowserCpuPercent,
      owned.reduce((n, r) => n + r[3], 0),
    );
    samples++;
  } catch {
    /* Unsupported process sampler is reported by zero samples. */
  }
}
const sampling = setInterval(sample, 500);
const launch = async (options) => {
  const backend = await launchFixture({
    origin,
    allowedPaths: options.allowedPaths,
    signal: options.signal,
  });
  active++;
  peak = Math.max(peak, active);
  let closed = false;
  return {
    open: async (url, ctx) => {
      const path = new URL(url).pathname;
      await backend.open(origin + path, ctx);
      if (path === '/crash') await backend.close();
    },
    read: async (ctx) => ({ ...(await backend.read(ctx)), origin: config.origin }),
    close: async () => {
      if (!closed) {
        closed = true;
        active--;
      }
      await backend.close();
    },
  };
};
function submit(id, path, timeoutMs = 30000) {
  submitCollection(fleet, config, {
    id,
    path,
    timeoutMs,
    fields: [
      { name: 'title', role: 'heading', type: 'string' },
      { name: 'number', role: 'text', type: 'number' },
    ],
  });
}
const start = performance.now(),
  cpuStart = process.cpuUsage();
try {
  for (let i = 0; i < 32; i++) submit(`job${i}`, `/job${i}`);
  for (let batch = 0; batch < 16; batch++) {
    const outcomes = await Promise.all(
      [0, 1].map(async () => {
        const t = performance.now();
        const r = await workOnce(fleet, config, { launch, capacity: 2 });
        latencies.push(performance.now() - t);
        return r;
      }),
    );
    assert(outcomes.every((r) => r.state === 'succeeded'));
    if (batch === 7) {
      fleet.close();
      fleet = openFleet(config);
    }
  }
  for (let i = 0; i < 32; i++) {
    assert.deepEqual(fleet.status(`job${i}`, { includePrivate: true }).result, {
      title: `Fixture ${i}`,
      number: i * 7 + 3,
    });
    assert.equal(requests.get(`/job${i}`), 1);
    assert.equal(fleet.timeline(`job${i}`).filter((e) => e.state === 'dispatched').length, 1);
  }
  submit('crash', '/crash');
  assert.equal((await workOnce(fleet, config, { launch, capacity: 2 })).state, 'unknown');
  const unknown = fleet.status('crash');
  for (let i = 0; i < 3; i++)
    assert.equal((await workOnce(fleet, config, { launch, capacity: 2 })).worked, false);
  assert.equal(requests.get('/crash'), 1);
  fleet.control('reconcile', {
    id: 'crash',
    outcome: 'failed',
    attempt: unknown.attempt,
    epoch: unknown.epoch,
    evidenceDigest: createHash('sha256')
      .update('controlled closed backend; one fixture request; no replay')
      .digest('hex'),
  });
  submit('deadline', '/deadline', 2000);
  const deadline = await workOnce(fleet, config, { launch, capacity: 2 });
  assert(['unknown', 'failed'].includes(deadline.state));
  assert.equal(requests.get('/deadline'), 1);
  assert.equal(fleet.timeline('deadline').filter((e) => e.state === 'dispatched').length, 1);
  assert(peak <= 2);
  assert.equal(active, 0);
  latencies.sort((a, b) => a - b);
  const elapsedMs = performance.now() - start;
  const report = {
    timestamp: new Date().toISOString(),
    fixture: 'loopback dynamic public collection',
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    successJobs: 32,
    totalJobs: 34,
    verifiedExtractions: 32,
    concurrency: 2,
    peakBrowserProcesses: peak,
    elapsedMs,
    successfulJobsPerMinute: 32 / (elapsedMs / 60000),
    latencyMs: { p50: latencies[16], p95: latencies[30], max: latencies[31] },
    resources: {
      samples,
      peakDescendantRssKiB: peakBrowserRssKiB,
      peakDescendantCpuPercent: peakBrowserCpuPercent,
      controllerCpuMicroseconds: process.cpuUsage(cpuStart),
      controllerMaxRssKiB: process.resourceUsage().maxRSS,
    },
    recovery: {
      queueReopenedAfter: 16,
      crashState: unknown.state,
      crashNavigationRequests: requests.get('/crash'),
      crashReplays: 0,
      deadlineState: deadline.state,
      deadlineNavigationRequests: requests.get('/deadline'),
    },
    stats: fleet.stats(),
    externalRequests: 0,
    limitations: [
      'single local run',
      'sandbox requested by launchFixture, no OS sandbox attestation',
      'peak browser processes counts top-level browser instances, descendants include renderers',
      'CPU sample is ps lifetime percentage sum',
      'external egress proxy/container deployment not exercised',
      'no inference or paid model calls',
      'physical human non-interruption not measured',
    ],
  };
  mkdirSync('docs/platform/results', { recursive: true });
  writeFileSync('docs/platform/results/fleet-soak.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  clearInterval(sampling);
  fleet.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
}
