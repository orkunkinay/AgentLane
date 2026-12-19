import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { launchFixture } from '../src/platform/isolated.js';
import { validateConfig, openFleet, submitCollection, workOnce } from '../src/platform/worker.js';
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<h1>Fixture events</h1><p id=counter>Loading</p><script>setTimeout(()=>document.getElementById("counter").textContent="42",350)</script>',
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const root = mkdtempSync(join(tmpdir(), 'fleet-browser-'));
const config = validateConfig({
  tenant: 'fixture',
  origin: 'https://www.wikipedia.org',
  proxy: 'http://egress:8080',
  directory: join(root, 'queue'),
  capacity: 2,
  paths: ['/'],
});
let f = openFleet(config, { init: true });
const launch = async (options) => {
  const backend = await launchFixture({
    origin,
    signal: options.signal,
    allowedPaths: options.allowedPaths,
  });
  return {
    open: (_, ctx) => backend.open(origin + '/', ctx),
    read: async (ctx) => ({ ...(await backend.read(ctx)), origin: config.origin }),
    close: () => backend.close(),
  };
};
try {
  for (let i = 0; i < 3; i++)
    submitCollection(f, config, {
      id: `fixture${i}`,
      path: '/',
      fields: [
        { name: 'title', role: 'heading', type: 'string' },
        { name: 'count', role: 'text', type: 'number' },
      ],
    });
  const start = performance.now();
  const first = await Promise.all([
    workOnce(f, config, { launch, capacity: 2 }),
    workOnce(f, config, { launch, capacity: 2 }),
  ]);
  assert.equal(first.filter((r) => r.worked).length, 2);
  f.close();
  f = openFleet(config);
  await workOnce(f, config, { launch, capacity: 2 });
  await workOnce(f, config, { launch, capacity: 2 });
  assert.equal(f.stats().states.succeeded, 3);
  for (let i = 0; i < 3; i++)
    assert.deepEqual(f.status(`fixture${i}`, { includePrivate: true }).result, {
      title: 'Fixture events',
      count: 42,
    });
  console.log(
    JSON.stringify({
      fixture: true,
      browserTasks: 3,
      elapsedMs: performance.now() - start,
      stats: f.stats(),
      externalRequests: 0,
    }),
  );
} finally {
  f.close();
  rmSync(root, { recursive: true, force: true });
  await new Promise((r) => server.close(r));
}
