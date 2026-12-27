// The setup page is already open when the first request reaches our server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';
const stop = process.argv[2] === '--stop';
const restart = process.argv[2] === '--restart';
const focus = process.argv[2] === '--focus';
if (process.argv.length !== (stop || restart || focus ? 3 : 2))
  throw Error('Usage: node experiments/browser-open-takeover.mjs [--stop|--restart|--focus]');
const arrived = Promise.withResolvers();
const out = { mode: process.argv[2]?.slice(2) ?? 'pause', requests: 0, writes: 0 };
let started, response, watchdog, rig;
const elapsed = () => Math.round(performance.now() - started);
const finish = (reason) => {
  if (!response || out.reason) return;
  out.reason = reason;
  out.serverMs = elapsed();
  response.end('<title>Retained</title><input>');
};
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') out.writes++;
  if (req.url === '/slow' && ++out.requests === 1) {
    started = performance.now();
    response = res;
    watchdog = setTimeout(() => finish('watchdog'), restart ? 12000 : 5000);
    arrived.resolve();
  } else res.end('<input>');
});
const client = new Client({ name: 'open-takeover', version: '1' });
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', timeout: 20000, skipOpen: true });
  const { context, human2, metadata } = rig;
  let worker = rig.worker;
  const workerUrl = worker.url();
  const internals = restart ? await context.newPage() : null;
  if (internals) await internals.goto('chrome://serviceworker-internals');
  const setup = await context.newPage();
  const button = (name) => setup.getByRole('button', { name, exact: true });
  await setup.goto(new URL('setup.html', worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  await human2.locator('input').fill('untouched draft');
  const selected = () =>
    worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ active: true, windowId }))[0]?.id,
      metadata.humanWindow,
    );
  const initial = await selected();
  assert(Number.isSafeInteger(initial));
  const key = join(rig.bridgeState, 'slow.json');
  // Also test an ordinary ephemeral client. A human release handle must
  // survive even though no persistent connection credential was issued.
  if (!restart) await createSessionKey(key);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: {
        AGENTLANE_STATE_DIR: rig.bridgeState,
        ...(!restart ? { AGENTLANE_SESSION_FILE: key } : {}),
      },
      stderr: 'pipe',
    }),
  );
  const opening = client.callTool(
    { name: 'lane_open', arguments: { url: origin + '/slow' } },
    undefined,
    { timeout: 20000 },
  );
  await Promise.race([
    arrived.promise,
    opening.then(() => assert.fail('No request reached the server')),
  ]);
  const take = button('Take control');
  if (!stop) {
    try {
      await take.waitFor({ timeout: 1300 });
      out.advertised = true;
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      // Distinguish a stale popup from unavailable handoff on older builds.
      out.advertised = false;
      await setup.reload();
      await take.waitFor();
    }
  }
  out.requestedMs = elapsed();
  if (focus) {
    // Operator action on the disposable headless window only. The response
    // arrives after focus moves, with no explicit takeover or stop request.
    const target = await worker.evaluate(async () => {
      const lane = globalThis.benchLane;
      const [owner] = lane.sessions.values();
      const epoch = lane.focusEpoch;
      const window = await chrome.windows.update(lane.windowId, { focused: true });
      if (!window.focused) throw Error('Could not simulate human focus');
      const deadline = performance.now() + 2000;
      while (epoch === lane.focusEpoch) {
        if (performance.now() > deadline) throw Error('Missing focus event');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return owner.tabId;
    });
    finish('focused');
    const result = await opening;
    const retained = await worker.evaluate(async (id) => {
      const lane = globalThis.benchLane;
      const current = await chrome.tabs.get(id).catch(() => null);
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      return {
        present: current?.windowId === lane.windowId,
        guarded: rules.some((r) => r.condition.tabIds?.includes(id)),
        owners: lane.sessions.size,
      };
    }, target);
    console.log(JSON.stringify({ afterFocus: retained, code: result.structuredContent?.code }));
    assert(retained.present && retained.guarded && retained.owners === 1);
  } else await (stop ? setup.locator('#stop-access') : take).click();
  const release = button('Release tab to me');
  await release.waitFor();
  out.controlMs = elapsed() - out.requestedMs;
  out.beforeHeaders = !out.reason;
  const row = setup.locator('.session-row');
  out.warning = /may be incomplete|navigation may still finish/.test(await row.innerText());
  out.handback = await button('Hand back to agent').isVisible();
  const held = await worker.evaluate(async () => {
    const lane = globalThis.benchLane;
    const [s] = lane.sessions.values();
    const { continuity } = await chrome.storage.session.get('continuity');
    const record = continuity?.owners.find((item) => item.tabId === s.tabId);
    return {
      tab: s.tabId,
      control: s.control,
      stopped: lane.accessStopped === true,
      releaseOnly: s.releaseOnly === true,
      heldRecord: record?.releaseOnly === true && record?.uncertain === true,
    };
  });
  const { tab, ...heldState } = held;
  Object.assign(out, heldState);
  if (restart) {
    await worker.evaluate(() => {
      globalThis.beforeTakeoverRestart = true;
    });
    await internals
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(workerUrl).host })
      .getByRole('button', { name: 'Stop', exact: true })
      .click();
    await setup.reload();
    await release.waitFor();
    worker = context.serviceWorkers().find((current) => current.url() === workerUrl);
    assert(worker);
    out.sameHeldTab = await worker.evaluate((id) => {
      const [owner] = globalThis.benchLane.sessions.values();
      return (
        !globalThis.beforeTakeoverRestart &&
        owner?.tabId === id &&
        owner.control === 'HUMAN_CONTROL' &&
        owner.releaseOnly === true &&
        owner.uncertain === true &&
        owner.reconciled === true
      );
    }, tab);
    assert(out.sameHeldTab);
    assert(!(await button('Hand back to agent').isVisible()));
    assert.match(await row.innerText(), /may be incomplete/);
  }
  await release.click();
  await row.waitFor({ state: 'detached' });
  out.releasedMs = elapsed() - out.requestedMs;
  finish('released');
  const reply = await opening;
  const details = reply.structuredContent;
  out.result = {
    error: reply.isError === true,
    code: details?.code,
    mayHaveExecuted: details?.mayHaveExecuted,
    retrySafe: details?.retrySafe,
    ...(focus
      ? {
          releaseGuidance:
            details?.humanActionRequired && details.recovery?.includes('Release tab to me'),
        }
      : {}),
  };
  // Check the tab that Chrome actually retained. Do not navigate or retry
  // the original request if Chrome abandoned it on debugger detachment.
  const until = performance.now() + 4000;
  while (true) {
    const document = await worker.evaluate(async (tabId) => {
      const current = await chrome.tabs.get(tabId);
      return current.status === 'complete' && !current.pendingUrl && current.title === 'Retained';
    }, tab);
    if (document || performance.now() >= until) {
      out.loaded = document;
      break;
    }
    await new Promise((done) => setTimeout(done, 40));
  }
  const after = await worker.evaluate(async (tabId) => {
    const lane = globalThis.benchLane;
    const tab = await chrome.tabs.get(tabId);
    const guards = await chrome.declarativeNetRequest.getSessionRules();
    const { continuity } = await chrome.storage.session.get('continuity');
    return {
      preserved: tab.windowId === lane.windowId,
      owners: lane.sessions.size,
      records: continuity?.owners.length,
      guards: guards.filter((r) => r.condition.tabIds?.includes(tabId)).length,
    };
  }, tab);
  Object.assign(out, after, {
    draftPreserved: (await human2.locator('input').inputValue()) === 'untouched draft',
    selectionPreserved: initial === (await selected()),
  });
  console.log(JSON.stringify(out));
  assert(out.preserved && out.loaded && out.selectionPreserved && out.draftPreserved);
  assert.equal(out.requests, 1);
  assert.equal(out.writes, 0);
  assert.deepEqual([out.owners, out.records, out.guards], [0, 0, 0]);
  assert.equal(out.control, 'HUMAN_CONTROL');
  assert.equal(out.stopped, stop);
  assert(out.result.error && out.result.mayHaveExecuted && out.result.retrySafe === false);
  assert.equal(out.result.code, 'OPERATION_OUTCOME_UNKNOWN');
  if (!stop) assert(out.advertised, 'Setup needed a manual refresh');
  if (focus) assert(!out.beforeHeaders && out.reason === 'focused' && out.result.releaseGuidance);
  else assert(out.beforeHeaders && out.reason === 'released', 'Release waited on a server');
  assert(out.warning && !out.handback && out.releaseOnly && out.heldRecord);
} finally {
  clearTimeout(watchdog);
  finish('cleanup');
  await client.close();
  await rig?.close();
  server.close();
  server.closeAllConnections();
}
