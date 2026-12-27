// Hold only the acknowledgement of Chrome's real inactive creation. The
// disposable profile supplies both human and MCP windows. No page content
// or target identifiers leave the fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const mode = process.argv[2] ?? '--return';
if (!['--return', '--draft', '--select'].includes(mode) || process.argv.length > 3)
  throw Error('Usage: node experiments/browser-creation-return.mjs [--return|--draft|--select]');
const change = mode.slice(2);
let visits = 0;
const server = createServer((req, res) => {
  if (req.url === '/agent') visits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>Local</title><input aria-label="Draft">');
});
let rig;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 25000 });
  const { worker } = rig;
  await worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const create = lane.api.tabs.create.bind(lane.api.tabs);
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    globalThis.waitForCreated = started.promise;
    globalThis.acknowledge = reply.resolve;
    lane.api.tabs.create = async (args) => {
      const tab = await create(args);
      lane.api.tabs.create = create;
      const info = { id: tab.id, started: performance.now(), detach: 0, activated: 0 };
      globalThis.openInfo = info;
      chrome.tabs.onDetached.addListener((id) => {
        if (id === tab.id) info.detach++;
      });
      chrome.tabs.onActivated.addListener(({ tabId }) => {
        if (tabId === tab.id) info.activated++;
      });
      started.resolve();
      await reply.promise;
      return tab;
    };
  });
  const page = rig.context.waitForEvent('page');
  const pending = rig.call('open', { url: origin + '/agent' }).then(
    (result) => ({ opened: result.opened }),
    (error) => ({ opened: false, code: error.name }),
  );
  await Promise.race([
    worker.evaluate(() => globalThis.waitForCreated),
    pending.then(() => assert.fail('The fixture did not reach tab creation')),
  ]);
  const tab = await page;
  if (change === 'draft') {
    await tab.goto(origin + '/draft');
    await tab.locator('input').fill('local draft');
  }
  const evidence = await worker.evaluate(
    async ({ change, origin }) => {
      const { windowId } = globalThis.benchLane;
      const info = globalThis.openInfo;
      const { id } = info;
      const all = await chrome.tabs.query({});
      const anchor = all.find((t) => t.active && t.windowId === windowId);
      const human = all.find((t) => t.url === origin + '/seed');
      if (change === 'return') {
        await chrome.tabs.move(id, { windowId: human.windowId, index: -1 });
        await chrome.tabs.move(id, { windowId, index: -1 });
      } else if (change === 'select') {
        await chrome.tabs.update(id, { active: true });
        await chrome.tabs.update(anchor.id, { active: true });
      }
      const current = await chrome.tabs.get(id);
      const background = current.windowId === windowId && current.active === false;
      const { detach, activated } = info;
      const lagMs = Math.round(performance.now() - info.started);
      globalThis.acknowledge();
      return { detach, activated, background, lagMs };
    },
    { change, origin },
  );
  const result = await pending;
  if (result.opened) await tab.waitForURL(origin + '/agent');
  const owned = await worker.evaluate(() => globalThis.benchLane.sessions.size);
  const survived = !tab.isClosed();
  const draftPreserved =
    change === 'draft'
      ? survived &&
        tab.url() === origin + '/draft' &&
        (await tab.locator('input').inputValue()) === 'local draft'
      : undefined;
  console.log(
    JSON.stringify({ change, ...evidence, ...result, owned, visits, survived, draftPreserved }),
  );
  if (change === 'return') assert.equal(evidence.detach, 2);
  if (change === 'select') assert.equal(evidence.activated, 1);
  assert(evidence.background);
  assert.equal(result.code, 'TARGET_OWNERSHIP_CONFLICT');
  assert.equal(owned, 0);
  assert.equal(visits, 0);
  assert(survived && draftPreserved !== false);
  assert((await rig.call('open', { url: origin + '/next' })).opened);
  assert((await rig.call('close')).closed);
  assert(!tab.isClosed());
  assert.equal(visits, 0);
  console.log(JSON.stringify({ freshOpenAndClose: true, preserved: true }));
} finally {
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
