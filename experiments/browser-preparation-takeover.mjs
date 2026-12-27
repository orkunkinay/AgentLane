// Interrupt a new transient MCP owner between rule installation and
// navigation. The person must be able to retire its rules after worker loss.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

let rig;
let requests = 0;
const server = createServer((req, res) => {
  if (req.url === '/agent') requests++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<input>');
});
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  const { worker, human2: popup, human } = rig;
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const status = () => popup.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
  await human.locator('input').fill('unrelated draft');
  const internals = await rig.context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  await popup.goto(new URL('setup.html', worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  await worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const prepare = lane.prepareTarget.bind(lane);
    const reached = Promise.withResolvers();
    globalThis.beforeNavigation = reached.promise;
    lane.prepareTarget = async (owner) => {
      reached.resolve(owner.tabId);
      const deadline = performance.now() + 12000;
      while (owner.control === 'AGENT_CONTROL') {
        if (performance.now() > deadline) throw Error('No takeover during preparation');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return prepare(owner);
    };
  });
  const open = rig.call('open', { url: origin + '/agent' }).then(
    () => ({ code: 'UNEXPECTED_SUCCESS' }),
    (error) => ({ code: error.name, intervention: error.assistanceRequested }),
  );
  const tab = await Promise.race([
    worker.evaluate(() => globalThis.beforeNavigation),
    open.then(() => assert.fail('Opening ended before target preparation')),
  ]);
  const inspect = () =>
    popup.evaluate(async (id) => {
      // The extension has no tabs permission for reading about: URLs.
      const target = (await chrome.debugger.getTargets()).find(
        (t) => t.type === 'page' && t.tabId === id,
      );
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      return {
        blank: target?.url === 'about:blank',
        guarded: rules.some((r) => r.condition.tabIds?.includes(id)),
      };
    }, tab);
  await popup.reload();
  await button('Take control').click();
  const result = await open;
  assert.equal(result.code, 'HUMAN_CONTROL');
  assert(result.intervention);
  const release = button('Release tab to me');
  await release.waitFor();
  const before = await status();
  assert.equal(before.sessions[0].control, 'HUMAN_CONTROL');
  assert.equal(requests, 0);
  assert.deepEqual(await inspect(), { blank: true, guarded: true });
  await internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(worker.url()).host })
    .getByRole('button', { name: 'Stop', exact: true })
    .click();
  await popup.reload();
  const after = await status();
  assert.notEqual(after.setupVersion.instance, before.setupVersion.instance);
  const target = await inspect();
  console.log(
    JSON.stringify({
      ...result,
      requests,
      restarted: true,
      ...target,
      owners: after.activeSessions,
    }),
  );
  assert.deepEqual(target, { blank: true, guarded: true });
  assert.equal(after.activeSessions, 1);
  const [held] = after.sessions;
  assert.equal(held.surfaceId, before.sessions[0].surfaceId);
  assert(held.releaseOnly && !held.uncertain);
  assert(!(await button('Hand back to agent').isVisible()));
  await release.click();
  await popup.waitForFunction(
    async () => (await chrome.runtime.sendMessage({ op: 'status' })).activeSessions === 0,
  );
  assert.deepEqual(await inspect(), { blank: true, guarded: false });
  assert.equal(await human.locator('input').inputValue(), 'unrelated draft');
  assert.equal(requests, 0);
  console.log(JSON.stringify({ requests, released: true, guarded: false, draftPreserved: true }));
} finally {
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
