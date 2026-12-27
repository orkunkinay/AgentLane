// Delay one genuine Chrome reply until a different MCP identity finishes
// or reaches its own deadline. No browser operation is sent a second time.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const mode = process.argv[2];
if (!['--create', '--lookup'].includes(mode) || process.argv.length !== 3)
  throw Error('Usage: node experiments/browser-tab-deadline.mjs --create|--lookup');
const operation = mode.slice(2);
let visits = 0,
  peerVisits = 0;
const server = createServer((req, res) => {
  if (req.url === '/agent') visits++;
  if (req.url === '/peer') peerVisits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>Local</title><input aria-label="Draft">');
});
let rig, client;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { BrowserClient } = await import('../src/client.js');
  client = new BrowserClient({ ephemeral: true });
  const { worker } = rig;
  const create = operation === 'create';
  const url = origin + '/agent';
  let original, draft;
  if (!create) {
    original = await client.call('open', { url });
    draft = await rig.ready();
    await draft.locator('input').fill('local draft');
  }
  await worker.evaluate((create) => {
    const lane = globalThis.benchLane;
    const method = create ? 'create' : 'get';
    const api = lane.api.tabs;
    const original = api[method].bind(api);
    const ready = Promise.withResolvers();
    const late = Promise.withResolvers();
    globalThis.started = ready.promise;
    globalThis.finish = late.resolve;
    api[method] = async (...args) => {
      api[method] = original;
      const tab = await original(...args);
      let removals = 0;
      const remove = api.remove.bind(api);
      api.remove = (id) => {
        if (id === tab.id) removals++;
        return remove(id);
      };
      globalThis.evidence = async () => {
        const live = await api.get(tab.id).catch(() => null);
        return {
          originalPresent: live?.windowId === lane.windowId,
          originalOwned: [...lane.sessions.values()].some((owner) => owner.tabId === tab.id),
          removals,
        };
      };
      ready.resolve();
      await late.promise;
      return tab;
    };
  }, create);
  const slow = (create ? client.call('open', { url }) : client.call('close')).then(
    () => ({ success: true }),
    (error) => ({
      code: error.details?.code,
      mayHaveExecuted: error.details?.mayHaveExecuted,
      retrySafe: error.details?.retrySafe,
    }),
  );
  await Promise.race([
    worker.evaluate(() => globalThis.started),
    slow.then(() => assert.fail('The intended Chrome request did not start')),
  ]);
  const start = performance.now();
  const peer = await rig.call('open', { url: origin + '/peer' }).then(
    (r) => ({ opened: r.opened }),
    (error) => ({ opened: false, error: error.name }),
  );
  const waitMs = Math.round(performance.now() - start);
  await worker.evaluate(() => globalThis.finish());
  const outcome = await slow;
  console.log(JSON.stringify({ operation, peer, waitMs, outcome }));
  assert(peer.opened, 'An independent client could not open while the reply was missing');
  assert.equal(outcome.code, create ? 'OPERATION_OUTCOME_UNKNOWN' : 'SESSION_RECOVERY_REQUIRED');
  assert.equal(outcome.mayHaveExecuted, create);
  assert.equal(outcome.retrySafe, false);
  const { surface } = await client.call('status');
  if (create) assert.equal(surface, null);
  else {
    assert.equal(surface.id, original.id);
    assert.equal(await draft.locator('input').inputValue(), 'local draft');
  }
  assert((await rig.call('screenshot')).frame);
  assert((await rig.call('close')).closed);
  const receipt = await worker.evaluate(() => globalThis.evidence());
  console.log(JSON.stringify({ ...receipt, visits, peerVisits }));
  assert.deepEqual(receipt, { originalPresent: true, originalOwned: !create, removals: 0 });
  assert.equal(visits, create ? 0 : 1);
  assert.equal(peerVisits, 1);
} finally {
  await client?.close();
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
