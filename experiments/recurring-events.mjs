// Serial loopback qualification of the real isolated worker and operator ledger.
// The production egress path is never configured to accept private addresses.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openEventLedger } from '../examples/recurring-events.mjs';
import { launchFixture } from '../src/platform/isolated.js';
import { engineRelease, engineVersion } from '../src/platform/engine.js';
import { openFleet, validateConfig, workOnce } from '../src/platform/worker.js';

const resultPath = resolve('docs/platform/results/recurring-events.json');
const previous = await readFile(resultPath, 'utf8')
  .then(JSON.parse)
  .catch((error) => {
    if (error.code === 'ENOENT') return { trials: [] };
    throw error;
  });
if (!Array.isArray(previous.trials)) throw Error('Existing evidence has an unknown format');
const root = await mkdtemp(join(tmpdir(), 'recurring-browser-'));
let generation = 1,
  fleet,
  ledger,
  launches = 0,
  active = 0,
  peak = 0;
const cancellation = new AbortController();
let pendingOperation,
  phase = 'setup';
const requests = [],
  held = new Set();
const navigationStarted = Promise.withResolvers();
const record = (eventId, venue = 'North Hall', date = '2026-12-21') => ({
  eventId,
  title: 'Same title',
  date,
  venue,
});
const pages = {
  1: { '/events': [record('e1'), record('e2')], '/other': [record('e1')] },
  2: { '/events': [record('e1', 'South Hall', '2026-12-20')], '/other': [record('e3')] },
};
function html(records) {
  return (
    '<!doctype html><meta charset=utf-8><style>body{margin:12px;font:16px sans-serif}article{width:650px;padding:10px;margin:10px;border:1px solid}h2,p{margin:5px}</style>' +
    records
      .map(
        (row) =>
          `<article><h2>${row.title}</h2><p>Event ID ${row.eventId}</p><p>Date ${row.date}</p><p>Venue ${row.venue}</p></article>`,
      )
      .join('')
  );
}
const server = createServer((request, response) => {
  requests.push({ path: request.url, method: request.method, generation });
  if (request.url === '/held') {
    held.add(response);
    response.on('close', () => held.delete(response));
    navigationStarted.resolve();
    return;
  }
  const records = pages[generation][request.url];
  if (!records || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  response.end(html(records));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const config = validateConfig({
  tenant: 'recurring-fixture',
  origin: 'https://positive.agentlane-fixture.org',
  proxy: 'http://egress:8080',
  directory: join(root, 'queue'),
  capacity: 1,
  paths: ['/events', '/other', '/held'],
});
const batch = (sequence) => ({
  id: 'batch-' + sequence,
  sequence,
  jobs: ['/events', '/other'].map((path, index) => ({
    id: `occurrence-${sequence}-${index}`,
    path,
  })),
});
const started = performance.now();
const trial = {
  at: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  browser: engineVersion,
  engineArchiveSha256: engineRelease().sha256,
  engineTreeSha256: engineRelease().tree,
  headless: true,
  serial: true,
  fixtureOnly: true,
  modelCalls: 0,
  outcome: 'failed',
};
try {
  try {
    trial.source = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    trial.sourceDirty = !!execFileSync('git', ['status', '--porcelain'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    trial.source = null;
  }
  trial.sourceHashes = Object.fromEntries(
    await Promise.all(
      [
        'experiments/recurring-events.mjs',
        'examples/recurring-events.mjs',
        'src/platform/worker.js',
        'src/platform/fleet.js',
        'src/platform/isolated.js',
        'src/platform/fields.js',
        'src/platform/engine.js',
        'extension/semantic.js',
      ].map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      ]),
    ),
  );
  await mkdir(join(root, 'ledger'), { mode: 0o700 });
  fleet = openFleet(config, { init: true });
  ledger = openEventLedger({ directory: join(root, 'ledger'), config });
  const launch = async (options) => {
    assert.equal(active, 0, 'A previous browser was not released');
    const browser = await launchFixture({
      origin,
      allowedPaths: options.allowedPaths,
      signal: options.signal,
      stable: true,
    });
    launches++;
    active++;
    peak = Math.max(peak, active);
    let closed = false;
    return {
      open: (url, ctx) => browser.open(origin + new URL(url).pathname, ctx),
      read: async (ctx) => {
        const state = await browser.read(ctx);
        assert.equal(state.origin, origin);
        return { ...state, origin: config.origin };
      },
      close: async () => {
        if (closed) return;
        closed = true;
        await browser.close();
        active--;
      },
    };
  };
  for (const sequence of [1, 2]) {
    phase = 'occurrence-' + sequence;
    generation = sequence;
    const manifest = batch(sequence);
    assert.equal(ledger.batch(fleet, manifest).state, 'pending');
    assert.equal(ledger.batch(fleet, manifest).state, 'pending');
    assert.equal(fleet.stats().states.queued, 2);
    for (const job of manifest.jobs) {
      const result = await workOnce(fleet, config, { launch, capacity: 1 });
      assert.equal(result.id, job.id);
      assert.equal(result.state, 'succeeded', JSON.stringify(result));
      assert.deepEqual(fleet.status(job.id, { includePrivate: true }).result, {
        extent: 'viewport',
        records: pages[sequence][job.path],
      });
    }
    const committed = ledger.batch(fleet, manifest);
    assert.equal(committed.state, 'committed');
    assert.equal(committed.receipts, 2);
    assert.equal(ledger.batch(fleet, manifest).reused, true);
    assert.equal((await workOnce(fleet, config, { launch, capacity: 1 })).worked, false);
    if (sequence === 1) {
      assert.equal(ledger.events().length, 2);
      assert.equal(ledger.receipts().length, 2);
      ledger.close();
      fleet.close();
      fleet = openFleet(config);
      ledger = openEventLedger({ directory: join(root, 'ledger'), config });
    }
  }
  const expectedEvents = [
    { origin: config.origin, ...record('e1', 'South Hall', '2026-12-20'), sequence: 2 },
    { origin: config.origin, ...record('e2'), sequence: 1 },
    { origin: config.origin, ...record('e3'), sequence: 2 },
  ];
  assert.deepEqual(
    ledger.events().map((row) => ({ ...row })),
    expectedEvents,
  );
  assert.equal(ledger.receipts().length, 4);
  assert.equal(ledger.audit().retainedReceipts, 4);
  const beforeReplay = requests.length;
  assert.equal(ledger.batch(fleet, batch(1)).reused, true);
  assert.deepEqual(
    ledger.events().map((row) => ({ ...row })),
    expectedEvents,
  );
  assert.equal(requests.length, beforeReplay);

  phase = 'uncertain-recovery';
  const uncertain = {
    id: 'batch-3',
    sequence: 3,
    jobs: [{ id: 'uncertain-occurrence', path: '/held' }],
  };
  assert.equal(ledger.batch(fleet, uncertain).state, 'pending');
  const operation = (pendingOperation = workOnce(fleet, config, {
    launch,
    capacity: 1,
    signal: cancellation.signal,
  }));
  const watchdog = setTimeout(
    () => navigationStarted.reject(Error('Held navigation did not start')),
    20000,
  );
  try {
    await navigationStarted.promise;
  } finally {
    clearTimeout(watchdog);
  }
  fleet.control('cancel', { id: uncertain.jobs[0].id });
  const interrupted = await operation;
  pendingOperation = undefined;
  assert.equal(interrupted.state, 'unknown');
  assert.equal(fleet.status(uncertain.jobs[0].id).state, 'unknown');
  assert.throws(() => ledger.batch(fleet, uncertain), /BATCH_BLOCKED/);
  ledger.close();
  fleet.close();
  fleet = openFleet(config);
  ledger = openEventLedger({ directory: join(root, 'ledger'), config });
  assert.throws(() => ledger.batch(fleet, uncertain), /BATCH_BLOCKED/);
  assert.equal((await workOnce(fleet, config, { launch, capacity: 1 })).worked, false);
  assert.deepEqual(
    ledger.events().map((row) => ({ ...row })),
    expectedEvents,
  );
  assert.equal(ledger.receipts().length, 4);
  assert.equal(requests.filter((request) => request.path === '/held').length, 1);
  assert.equal(requests.length, 5);
  assert(requests.every((request) => request.method === 'GET'));
  assert.equal(launches, 5);
  assert.equal(peak, 1);
  assert.equal(active, 0);
  Object.assign(trial, {
    outcome: 'passed',
    browserLaunches: launches,
    peakBrowsers: peak,
    successfulReceipts: 4,
    retainedReceipts: ledger.audit().retainedReceipts,
    eventCount: expectedEvents.length,
    storedEvents: expectedEvents,
    occurrenceReplayRequests: requests.length - beforeReplay - 1,
    cancelledOutcome: interrupted.state,
    unknownHeldRequests: 1,
    decisions: ledger.audit().decisions,
    requests,
  });
} catch (error) {
  trial.failure = { code: error.code ?? 'FIXTURE_FAILED', name: error.name, phase };
  throw error;
} finally {
  trial.elapsedMs = Math.round(performance.now() - started);
  cancellation.abort();
  await pendingOperation?.catch(() => {});
  ledger?.close();
  fleet?.close();
  for (const response of held) response.destroy();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
  previous.trials.push(trial);
  await writeFile(resultPath, JSON.stringify(previous, null, 2) + '\n');
  console.log(
    JSON.stringify({
      outcome: trial.outcome,
      receipts: trial.successfulReceipts,
      events: trial.eventCount,
      browserLaunches: launches,
      elapsedMs: trial.elapsedMs,
    }),
  );
}
