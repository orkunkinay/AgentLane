import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

let held;
let heldClosed = false;
let navigationRequests = 0;
const server = createServer((request, response) => {
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-type', 'text/html');
  if (request.url === '/held-navigation') {
    navigationRequests++;
    held = response;
    response.once('close', () => {
      heldClosed = true;
    });
    server.emit('navigation-started');
    return;
  }
  response.end('<input aria-label="draft"><p>initial document</p>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const clients = [];
let rig;
async function connect(key) {
  const client = new Client({ name: 'pending-worker-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  return (tool, arguments_ = {}) =>
    client.callTool({ name: 'lane_' + tool, arguments: arguments_ }, undefined, { timeout: 15000 });
}
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000 });
  await rig.call('close');
  const setupUrl = new URL('setup.html', rig.worker.url()).href;
  const setup = await rig.context.newPage();
  await setup.goto(setupUrl);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  const key = join(rig.bridgeState, 'pending-worker.json');
  await createSessionKey(key);
  const first = await connect(key);
  const opened = await first('open', { url: origin + '/agent' });
  assert(!opened.isError, opened.content[0].text);
  const surface = opened.structuredContent.id;
  const screenshot = await first('screenshot');
  assert(!screenshot.isError, screenshot.content[0].text);
  const internals = await rig.context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  const stop = internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(rig.worker.url()).host })
    .getByRole('button', { name: 'Stop', exact: true });
  const navigationStarted = once(server, 'navigation-started', {
    signal: AbortSignal.timeout(12000),
  });
  const interrupted = first('navigate', { url: origin + '/held-navigation' }).then(
    (result) => Boolean(result.isError),
    () => true,
  );
  await navigationStarted;
  const before = await rig.worker.evaluate(async (surface) => {
    globalThis.fixtureWorkerBeforeRestart = true;
    const owner = [...benchLane.sessions.values()].find((entry) => entry.surfaceId === surface);
    const tab = await chrome.tabs.get(owner.tabId);
    return { tabId: owner.tabId, pending: Boolean(tab.pendingUrl) };
  }, surface);
  assert(before.pending);
  await stop.click();
  await clients[0].close();

  // The setup page wakes the newly created worker and reads the real continuity state.
  await setup.reload();
  const worker = rig.context.serviceWorkers().find((entry) => entry.url() === rig.worker.url());
  assert(worker);
  await setup.getByRole('button', { name: 'Hand back to agent', exact: true }).waitFor();
  const after = await worker.evaluate(async (surface) => {
    const owner = [...benchLane.sessions.values()].find((entry) => entry.surfaceId === surface);
    const tab = await chrome.tabs.get(owner.tabId);
    return {
      oldGlobals: Boolean(globalThis.fixtureWorkerBeforeRestart),
      tabId: owner.tabId,
      control: owner.control,
      pending: Boolean(tab.pendingUrl),
      loading: tab.status,
    };
  }, surface);
  assert.equal(after.oldGlobals, false);
  assert.equal(after.tabId, before.tabId);
  assert.equal(after.control, 'HUMAN_CONTROL');
  await worker.evaluate(() => benchConnect());
  const next = await connect(key);
  const preHandback = await next('open', { action: 'resume' });
  assert.equal(preHandback.structuredContent?.code, 'HUMAN_CONTROL');
  await setup.getByText('The previous navigation may still finish.', { exact: true }).waitFor();
  await setup.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  const during = await next('open', { action: 'resume' });
  const pendingAtAttempt = await worker.evaluate(
    async (tabId) => Boolean((await chrome.tabs.get(tabId)).pendingUrl),
    before.tabId,
  );
  assert.equal(during.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert(pendingAtAttempt && !heldClosed);
  const requestClosedBeforeRelease = heldClosed;
  held.end('<input aria-label="draft"><p>late document</p>');
  await worker.evaluate(async (tabId) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (!(await chrome.tabs.get(tabId)).pendingUrl) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Browser never settled the held navigation');
  }, before.tabId);
  const resumed = await next('open', { action: 'resume' });
  assert(!resumed.isError, resumed.content[0].text);
  assert.equal(resumed.structuredContent.id, surface);
  const stale = await next('type', {
    frame: JSON.parse(screenshot.content[1].text).frame,
    text: 'stale input',
  });
  assert.equal(stale.structuredContent?.code, 'OBSERVATION_REQUIRED');
  const fresh = await next('screenshot');
  assert(!fresh.isError, fresh.content[0].text);
  assert.equal(navigationRequests, 1);
  const result = {
    exactSurface: before.tabId === after.tabId,
    restarted: !after.oldGlobals,
    pendingAfterRestart: after.pending,
    pendingAtAttempt,
    heldRequestClosed: requestClosedBeforeRelease,
    recoveredAfterSettlement: true,
    staleFrameFenced: true,
    resumeAccepted: !during.isError,
    resumeCode: during.structuredContent?.code ?? null,
    interruptedAcknowledgement: await interrupted,
    navigationRequests,
  };
  console.log(JSON.stringify(result));
} finally {
  held?.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
