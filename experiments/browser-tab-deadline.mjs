// Delay one genuine Chrome reply until a different MCP identity finishes
// or reaches its own deadline. No browser operation is sent a second time.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const mode = process.argv[2];
if (
  !['--create', '--lookup', '--attach', '--update', '--rules'].includes(mode) ||
  process.argv.length !== 3
)
  throw Error(
    'Usage: node experiments/browser-tab-deadline.mjs --create|--lookup|--attach|--update|--rules',
  );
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
  const lookup = operation === 'lookup';
  const preparing = !create && !lookup;
  const url = origin + '/agent';
  let original, draft;
  if (lookup) {
    original = await client.call('open', { url });
    draft = await rig.ready();
    await draft.locator('input').fill('local draft');
  }
  await worker.evaluate((operation) => {
    const lane = globalThis.benchLane;
    const method = { lookup: 'get', rules: 'getSessionRules' }[operation] ?? operation;
    const api =
      operation === 'rules'
        ? lane.api.declarativeNetRequest
        : method === 'attach'
          ? lane.api.debugger
          : lane.api.tabs;
    const tabs = lane.api.tabs;
    const original = api[method].bind(api);
    const ready = Promise.withResolvers();
    const late = Promise.withResolvers();
    globalThis.started = ready.promise;
    globalThis.finish = late.resolve;
    api[method] = async (...args) => {
      api[method] = original;
      const reply = await original(...args);
      const tabId =
        operation === 'rules'
          ? [...lane.sessions.values()].find(
              (owner) => owner.operation?.op === 'open' && owner.operation.active,
            )?.tabId
          : method === 'attach'
            ? args[0].tabId
            : reply.id;
      if (!Number.isInteger(tabId)) throw Error('The delayed reply has no opening target');
      let removals = 0;
      const remove = tabs.remove.bind(tabs);
      tabs.remove = (id) => {
        if (id === tabId) removals++;
        return remove(id);
      };
      globalThis.evidence = async () => {
        const live = await tabs.get(tabId).catch(() => null);
        return {
          originalPresent: live?.windowId === lane.windowId,
          originalOwned: [...lane.sessions.values()].some((owner) => owner.tabId === tabId),
          removals,
        };
      };
      ready.resolve();
      await late.promise;
      return reply;
    };
  }, operation);
  const slow = (lookup ? client.call('close') : client.call('open', { url })).then(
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
  const codes = {
    create: 'OPERATION_OUTCOME_UNKNOWN',
    lookup: 'SESSION_RECOVERY_REQUIRED',
    attach: 'DEBUGGER_ATTACH_TIMEOUT',
    update: 'TAB_UPDATE_TIMEOUT',
    rules: 'BROWSER_RULES_UNAVAILABLE',
  };
  assert.equal(outcome.code, codes[operation]);
  assert.equal(outcome.mayHaveExecuted, create);
  assert.equal(outcome.retrySafe, false);
  const { surface } = await client.call('status');
  if (!lookup) assert.equal(surface, null);
  else {
    assert.equal(surface.id, original.id);
    assert.equal(await draft.locator('input').inputValue(), 'local draft');
  }
  assert((await rig.call('screenshot')).frame);
  assert((await rig.call('close')).closed);
  const receipt = await worker.evaluate(() => globalThis.evidence());
  console.log(JSON.stringify({ ...receipt, visits, peerVisits }));
  assert.deepEqual(receipt, {
    originalPresent: !preparing,
    originalOwned: lookup,
    removals: preparing ? 1 : 0,
  });
  assert.equal(visits, lookup ? 1 : 0);
  assert.equal(peerVisits, 1);
} finally {
  await client?.close();
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
