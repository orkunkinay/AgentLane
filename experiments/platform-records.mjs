// Verify evidence through both real browser transports and the public collection
// worker. Only the test's loopback server sees requests. No external model.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectChrome } from 'agentlane/platform';
import { withTestChrome } from '../examples/test-chrome.mjs';
import { executionSession } from '../src/platform/session.js';
import { launchFixture } from '../src/platform/isolated.js';
import { openFleet, submitCollection, validateConfig, workOnce } from '../src/platform/worker.js';

const records = { container: 'article', limit: 2 };
const fields = [
  { name: 'title', role: 'heading', type: 'string' },
  { name: 'venue', role: 'text', prefix: 'Venue', type: 'string' },
  { name: 'price', role: 'text', prefix: 'Price', type: 'number' },
];
const expected = {
  extent: 'viewport',
  records: [
    { title: 'Matinee', venue: 'East Hall', price: 8 },
    { title: 'Matinee', venue: 'West Hall', price: 16 },
  ],
};
const listing = `<!doctype html><meta charset="utf-8">
<style>main {display:flex;flex-direction:column-reverse} article{padding:15px;margin:10px;border:1px solid}</style>
<h1>Listings ready</h1><p>Venue OUTSIDE</p>
<main><article><h2>Matinee</h2><p>Venue East Hall</p><p>Price 8</p></article>
<article><h2>Matinee</h2><p>Price 16</p><p>Venue West Hall</p></article></main>`;
const pages = new Map([
  ['/events', listing],
  ['/missing', listing.replace('<p>Venue East Hall</p>', '')],
  ['/repeated', listing.replace('Price 8', 'Price 8</p><p>Price 10')],
  ['/overflow', listing.replace('</main>', '<article><h2>Other</h2></article></main>')],
]);
const config = (origin, paths) => ({
  tenant: 'demo',
  user: 'operator',
  agent: 'listings',
  objective: 'verify-venues',
  readRoles: ['heading', 'text'],
  records,
  origin,
  urls: paths.map((path) => origin + path),
  expiresAt: Date.now() + 60000,
  budgets: { ms: 60000, operations: 60 },
});
const summary = {};
async function check(session) {
  await session.open();
  assert.ok(await session.waitFor({ role: 'heading', name: 'Listings ready' }, 5000));
  await assert.rejects(session.collect([fields[1]]), { code: 'FIELD_NOT_READY' });
  const result = await session.collectRecords(fields);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), expected);
  assert.ok(Object.isFrozen(result.records) && Object.isFrozen(result.records[0]));
  assert.equal(session.stats().inference.calls, 0);
  return result.records.length;
}
await withTestChrome(listing, async ({ environment, origin, human }) => {
  const policy = config(origin, ['/agent']);
  const session = await connectChrome({ environment, policy });
  try {
    summary.chrome = await check(session);
  } finally {
    await session.close();
  }
  const { records: unused, ...labelsOnly } = policy;
  const plain = await connectChrome({ environment, policy: labelsOnly });
  try {
    await plain.open();
    await assert.rejects(plain.collectRecords(fields), { code: 'CAPABILITY_DENIED' });
    assert.equal(plain.stats().reads, 0);
  } finally {
    await plain.close();
  }
  assert.equal(await human.locator('input').inputValue(), 'Draft');
  summary.draftPreserved = true;
});

const ledger = [];
const server = createServer((request, response) => {
  if (request.method !== 'GET' || !pages.has(request.url)) return response.writeHead(404).end();
  ledger.push(request.url);
  response
    .writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    .end(pages.get(request.url));
});
const root = await mkdtemp(join(tmpdir(), 'al-article-'));
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  const paths = [...pages.keys()];
  const backend = await launchFixture({ origin, allowedPaths: paths });
  const isolated = executionSession({
    boundary: 'fixture',
    policy: config(origin, paths),
    backend,
  });
  try {
    summary.isolated = await check(isolated);
    for (const path of paths.slice(1)) {
      await isolated.navigate(origin + path);
      assert.ok(await isolated.waitFor({ role: 'heading', name: 'Listings ready' }, 5000));
      await assert.rejects(isolated.collectRecords(fields), { code: 'FIELD_NOT_READY' });
    }
    summary.incompleteRefusals = paths.length - 1;
  } finally {
    await isolated.close();
  }
  // Substitute the fixture origin only at the test launch boundary, never
  // turn on a private-address exception in the production egress path.
  const worker = validateConfig({
    tenant: 'fixture',
    origin: 'https://positive.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'queue'),
    capacity: 1,
    paths: ['/events'],
  });
  const fleet = openFleet(worker, { init: true });
  try {
    const job = { id: 'card-page', path: '/events', fields, records };
    submitCollection(fleet, worker, job);
    submitCollection(fleet, worker, job);
    const launch = async (options) => {
      const browser = await launchFixture({
        origin,
        signal: options.signal,
        allowedPaths: options.allowedPaths,
      });
      return {
        open: (_, ctx) => browser.open(origin + job.path, ctx),
        read: async (ctx) => {
          const raw = await browser.read(ctx);
          assert.equal(raw.origin, origin);
          assert.ok(!JSON.stringify(raw).includes('OUTSIDE'));
          return { ...raw, origin: worker.origin };
        },
        close: () => browser.close(),
      };
    };
    // This exercises record association under one allocated slot. Live cgroup
    // admission has its own fixture and can legitimately decline to schedule.
    const admitted = await workOnce(fleet, worker, { launch, capacity: 1 });
    assert.equal(admitted.state, 'succeeded', JSON.stringify(admitted));
    assert.deepEqual(fleet.status(job.id, { includePrivate: true }).result, expected);
    assert.ok(!JSON.stringify(fleet.status(job.id)).includes('East Hall'));
    assert.equal((await workOnce(fleet, worker, { launch, capacity: 1 })).worked, false);
    summary.worker = expected.records.length;
  } finally {
    fleet.close();
  }
  assert.deepEqual(ledger, [...paths, '/events']);
  summary.isolatedAndWorkerPageRequests = ledger.length;
  console.log(JSON.stringify(summary));
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
