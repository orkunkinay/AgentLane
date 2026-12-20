import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  openFleet,
  submitCollection,
  workOnce,
  validateConfig,
} from '../../src/platform/worker.js';
import { launchFixture } from '../../src/platform/isolated.js';

if (process.getuid() === 0) throw Error('Synthetic collection requires non-root execution');
const directory = await mkdtemp('/tmp/agentlane-collection-');
let requests = 0;
const server = http.createServer((request, response) => {
  if (request.url !== '/') {
    response.writeHead(404).end();
    return;
  }
  requests++;
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><h1>Synthetic event</h1>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${server.address().port}`;
const config = validateConfig({
  tenant: 'synthetic',
  origin: 'https://www.wikipedia.org',
  proxy: 'http://egress:8080',
  directory: join(directory, 'fleet'),
  capacity: 1,
  paths: ['/'],
});
let fleet;
try {
  fleet = openFleet(config, { init: true });
  submitCollection(fleet, config, {
    id: 'fixture-collection',
    path: '/',
    fields: [{ name: 'title', role: 'heading', type: 'string' }],
  });
  // The injected test adapter maps the synthetic loopback document to the grant's
  // logical origin. This exercises collection/queue behavior, not production egress.
  const outcome = await workOnce(fleet, config, {
    capacity: 1,
    launch: async ({ signal }) => {
      const backend = await launchFixture({
        origin: fixtureOrigin,
        signal,
        allowedPaths: ['/'],
        stable: true,
      });
      return {
        open: (url, ctx) => {
          assert.equal(url, `${config.origin}/`);
          return backend.open(`${fixtureOrigin}/`, ctx);
        },
        read: async (ctx) => ({ ...(await backend.read(ctx)), origin: config.origin }),
        close: () => backend.close(),
      };
    },
  });
  assert.equal(outcome.state, 'succeeded');
  const result = fleet.status('fixture-collection', { includePrivate: true });
  assert.deepEqual(result.result, { title: 'Synthetic event' });
  assert.equal(requests, 1);
  assert.equal((await workOnce(fleet, config, { capacity: 1 })).worked, false);
  assert.throws(() =>
    submitCollection(fleet, config, {
      id: 'disallowed-path',
      path: '/outside',
      fields: [{ name: 'title', role: 'heading', type: 'string' }],
    }),
  );
  console.log(
    JSON.stringify({
      event: 'synthetic_collection_passed',
      succeeded: 1,
      duplicateRequests: 0,
      unauthorizedPathDenied: true,
      productionEgressTested: false,
    }),
  );
} finally {
  fleet?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
