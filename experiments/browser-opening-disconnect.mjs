// Hold one real tab-creation acknowledgement while short-lived clients
// leave. All sockets, the native host and the browser belong to this fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createRig } from './benchmark/rig.mjs';

const requests = { departing: 0, churn: 0, live: 0, writes: 0 };
const server = createServer((req, res) => {
  if (req.method !== 'GET') requests.writes++;
  if (req.url === '/departing') requests.departing++;
  if (req.url === '/churn') requests.churn++;
  if (req.url === '/live') requests.live++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>Test</title><input>');
});
let rig;
const clients = [];
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { BrowserClient } = await import('../src/client.js');
  const { worker, human } = rig;
  await human.locator('input').fill('unaltered draft');
  await worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const run = lane.run.bind(lane);
    const cancel = lane.cancel.bind(lane);
    const create = lane.api.tabs.create.bind(lane.api.tabs);
    const hold = Promise.withResolvers();
    let opens = 0,
      departures = 0,
      created = 0;
    lane.api.tabs.create = async (...args) => {
      const tab = await create(...args);
      if (++created === 1) await hold.promise;
      return tab;
    };
    lane.run = (message) => {
      const pending = run(message);
      if (message.op === 'open') opens++;
      return pending;
    };
    lane.cancel = (session) => {
      const cleanup = cancel(session);
      departures++;
      return cleanup;
    };
    globalThis.openingGate = {
      release: () => hold.resolve(),
      async wait({ admitted, gone }) {
        const until = performance.now() + 7000;
        while (!created || opens < admitted || departures < gone) {
          if (performance.now() > until)
            throw Error(
              'Connection schedule missed ' +
                JSON.stringify({ opens, admitted, departures, gone, created }),
            );
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        // Allow rejected cleanup admissions and their finalizers to run.
        await new Promise((resolve) => setTimeout(resolve, 0));
        return { opens, departures, queued: lane.queued, capacity: lane.maxQueued };
      },
    };
  });
  const begin = (path) => {
    const client = new BrowserClient({ ephemeral: true });
    clients.push(client);
    const result = client.call('open', { url: origin + path }).then(
      (reply) => ({ opened: reply.opened }),
      (error) => ({ error: error.details?.code ?? 'NO_REPLY' }),
    );
    return { client, result };
  };
  const wait = (admitted, gone) =>
    worker.evaluate((goal) => globalThis.openingGate.wait(goal), { admitted, gone });
  const start = performance.now();
  const first = begin('/departing');
  await wait(1, 0);
  // At most 13 simultaneous connections. An abandoned open and an
  // unnecessary close used to occupy two extension slots per departure.
  const churn = [];
  while (churn.length < 63) {
    const batch = Array.from({ length: Math.min(12, 63 - churn.length) }, () => begin('/churn'));
    await Promise.race([
      wait(1 + churn.length + batch.length, churn.length),
      ...batch.map(({ result }) =>
        result.then((reply) => assert.fail('Early open response ' + JSON.stringify(reply))),
      ),
    ]);
    for (const entry of batch) entry.client.close();
    churn.push(...batch);
    await wait(1 + churn.length, churn.length);
    // Leave room for normal browser admission at the conservative refill rate.
    await delay(420);
  }
  const survivor = begin('/live');
  const load = await wait(65, 63);
  first.client.close();
  await wait(65, 64);
  const heldMs = Math.round(performance.now() - start);
  await worker.evaluate(() => globalThis.openingGate.release());
  const remaining = await survivor.result;
  const abandoned = await Promise.all([first, ...churn].map((entry) => entry.result));
  assert.equal(abandoned.filter((r) => r.error).length, 64);
  assert(remaining.opened);
  assert((await survivor.client.call('screenshot')).frame);
  assert((await survivor.client.call('close')).closed);
  const after = await worker.evaluate(async () => {
    const lane = globalThis.benchLane;
    const tabs = await chrome.tabs.query({ windowId: lane.windowId });
    return {
      owners: lane.sessions.size,
      queued: lane.queued,
      cancelled: lane.cancelled.size,
      tabs: tabs.length,
    };
  });
  console.log(JSON.stringify({ load, heldMs, requests, after }));
  assert.deepEqual(requests, { departing: 0, churn: 0, live: 1, writes: 0 });
  assert.deepEqual(load, { opens: 65, departures: 63, queued: 65, capacity: 128 });
  assert.deepEqual(after, { owners: 0, queued: 0, cancelled: 0, tabs: 1 });
  assert.equal(await human.locator('input').inputValue(), 'unaltered draft');
} finally {
  for (const client of clients) client.close();
  await rig?.worker.evaluate(() => globalThis.openingGate?.release()).catch(() => {});
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
