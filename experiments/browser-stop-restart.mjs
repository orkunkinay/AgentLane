// Keep one exact tab through a failed startup, a rejected local stop and
// the next worker. Only the disposable extension has the cold-read gate.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

let rig;
const client = new Client({ name: 'cold-stop', version: '1' });
const result = { visits: 0, writes: 0, restarts: 0 };
const server = createServer((request, response) => {
  if (request.method !== 'GET') result.writes++;
  if (request.url === '/task') result.visits++;
  response.setHeader('Content-Type', 'text/html');
  response.setHeader('Cache-Control', 'no-store');
  response.end('<input><title>Review fixture</title>');
});
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    holdWitnessRead: true,
    timeout: 20000,
  });
  const { context, human2, metadata } = rig;
  let worker = rig.worker;
  const url = worker.url();
  const internals = await context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  const restart = async () => {
    await worker.evaluate(() => {
      globalThis.previousWorker = true;
    });
    await internals
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(url).host })
      .getByRole('button', { name: 'Stop', exact: true })
      .click();
    await popup.reload();
    worker = context.serviceWorkers().find((w) => w.url() === url);
    assert(worker);
    await worker.evaluate(async () => {
      if (globalThis.previousWorker) throw Error('The worker did not restart.');
      const until = performance.now() + 12000;
      while (!globalThis.benchFinishRestore) {
        if (performance.now() > until) throw Error('The saved tab was not found.');
        await new Promise((done) => setTimeout(done, 10));
      }
    });
    result.restarts++;
  };
  const popup = await context.newPage();
  await popup.goto(new URL('setup.html', url).href);
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const status = () => popup.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  await human2.locator('input').fill('draft to keep');
  const key = join(rig.bridgeState, 'saved.json');
  await createSessionKey(key);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      stderr: 'pipe',
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  const opened = await client.callTool({ name: 'lane_open', arguments: { url: origin + '/task' } });
  assert(!opened.isError && opened.structuredContent?.id);
  assert(!(await client.callTool({ name: 'lane_screenshot', arguments: {} })).isError);
  const selected = () =>
    worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0]?.id,
      metadata.humanWindow,
    );
  const initial = await selected();
  assert(Number.isSafeInteger(initial));
  const tab = await worker.evaluate(async (id) => {
    const { continuity } = await chrome.storage.session.get('continuity');
    const owner = continuity.owners.find((s) => s.surfaceId === id);
    if (!owner?.target) throw Error('Missing initial target proof.');
    return owner.tabId;
  }, opened.structuredContent.id);
  await restart();
  result.failedReads = await worker.evaluate(async () => {
    let reads = 0;
    chrome.debugger.getTargets = async () => {
      reads++;
      throw Error('Synthetic metadata failure');
    };
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    globalThis.failedStops = 0;
    chrome.storage.local.set = async (data) => {
      if (!data.lastBrowserStop) return set(data);
      globalThis.failedStops++;
      throw Error('Synthetic local settings failure');
    };
    await globalThis.benchFinishRestore().then(
      () => {
        throw Error('Expected cold metadata refusal');
      },
      (error) => {
        if (!error.message.includes('saved browser targets')) throw error;
      },
    );
    return reads;
  });
  assert.equal(result.failedReads, 2);
  await popup.locator('#form-error').waitFor();
  result.stopVisible = await button('Stop browser access').isVisible();
  if (result.stopVisible) await button('Stop browser access').click();
  else {
    // On a build missing the control, submit the same packaged setup
    // message to measure whether the worker would retain the stop.
    await popup.evaluate(() => chrome.runtime.sendMessage({ op: 'stopAccess' }));
  }
  await popup.waitForFunction(async () => {
    const s = await chrome.runtime.sendMessage({ op: 'status' });
    return s.accessStopped && s.stopSaveFailed && !s.stopping;
  });
  result.failedStops = await worker.evaluate(() => globalThis.failedStops);
  assert.equal(result.failedStops, 1);
  await restart();
  await worker.evaluate(() => globalThis.benchFinishRestore());
  const restored = await status();
  const [owner] = restored.sessions;
  Object.assign(result, {
    stopped: restored.accessStopped,
    needsRetry: restored.stopSaveFailed,
    needsConsent: restored.consentRequired,
    releaseOnly: !!owner?.releaseOnly,
    sameSurface: owner?.surfaceId === opened.structuredContent.id,
    sameTab: await worker.evaluate(
      (id) => [...globalThis.benchLane.sessions.values()][0]?.tabId === id,
      tab,
    ),
  });
  console.log(JSON.stringify(result));
  assert(result.stopped && result.needsRetry && result.needsConsent && result.releaseOnly);
  assert(!restored.semanticConsent && restored.bridge === 'disconnected');
  assert(result.sameSurface && result.sameTab && restored.sessions.length === 1);
  await button('Retry saving stop').click();
  await popup.locator('#stop-error').waitFor({ state: 'hidden' });
  const retry = await status();
  assert(retry.accessStopped && !retry.stopSaveFailed);
  assert.equal(await button('Hand back to agent').count(), 0);
  await button('Release tab to me').click();
  await popup.locator('.session-row').waitFor({ state: 'detached' });
  assert((await status()).consentRequired);
  assert(!(await popup.locator('#consent').isChecked()));
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  const fresh = await status();
  assert(!fresh.accessStopped && !fresh.stopSaveFailed && fresh.bridge === 'connected');
  assert.equal(fresh.sessions.length, 0);
  assert(
    await worker.evaluate(async (id) => {
      const { continuity, continuityStop } = await chrome.storage.session.get([
        'continuity',
        'continuityStop',
      ]);
      const { lastBrowserStop, acceptedBrowserStop } = await chrome.storage.local.get([
        'lastBrowserStop',
        'acceptedBrowserStop',
      ]);
      return (
        !continuityStop &&
        !continuity.stopped &&
        !continuity.owners.length &&
        !!lastBrowserStop &&
        lastBrowserStop === acceptedBrowserStop &&
        (await chrome.tabs.get(id)).id === id
      );
    }, tab),
  );
  assert.equal(await selected(), initial);
  assert.equal(await human2.locator('input').inputValue(), 'draft to keep');
  assert.equal(result.visits, 1);
  assert.equal(result.writes, 0);
  console.log(
    JSON.stringify({
      retryConfirmed: true,
      explicitConsent: true,
      owners: 0,
      draftPreserved: true,
      selectionPreserved: true,
      visits: result.visits,
      writes: result.writes,
      physicalInput: 'unmeasured',
    }),
  );
  assert(result.stopVisible, 'Missing emergency control during startup failure');
} finally {
  await client.close();
  await rig?.close();
  server.close();
  server.closeAllConnections();
}
