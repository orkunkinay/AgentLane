import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const requireOrdered = process.argv.includes('--require-ordered');
const restart = process.argv.includes('--restart');
const parallelControl = process.argv.includes('--parallel-control');
const staleError = process.argv.includes('--stale-error');
const server = createServer((request, reply) => {
  reply.setHeader('Content-Type', 'text/html; charset=utf-8');
  const title = request.url === '/peer' ? 'Peer fixture' : 'Original fixture';
  reply.end('<title>' + title + '</title><input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const client = new Client({ name: 'setup-order-fixture', version: '1' });
const clients = [client];
let rig;

async function openFixture(client, key, path) {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  const opened = await client.callTool({
    name: 'lane_open',
    arguments: { url: origin + path },
  });
  assert(!opened.isError, JSON.stringify(opened.structuredContent));
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 14000,
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const setup = rig.human2;
  await setup.addInitScript((staleError) => {
    if (!chrome?.runtime?.sendMessage) return;
    const rawSend = chrome.runtime.sendMessage;
    const probe = {
      arm: false,
      inFlight: 0,
      peak: 0,
      issued: 0,
      notifications: 0,
      oldSnapshot: null,
      released: false,
      staleRenders: 0,
      watchForOldControl: false,
    };
    globalThis.refreshProbe = probe;
    chrome.runtime.onMessage.addListener((message) => {
      if (message.op === 'stateChanged') probe.notifications++;
    });
    chrome.runtime.sendMessage = async function (message, ...args) {
      if (message?.op === 'pause' && probe.armPause) {
        probe.armPause = false;
        const result = await rawSend.call(this, message, ...args);
        const gate = Promise.withResolvers();
        probe.releasePause = gate.resolve;
        await gate.promise;
        probe.pauseReleased = true;
        return result;
      }
      if (message?.op !== 'status') return rawSend.call(this, message, ...args);
      const held = probe.arm;
      probe.arm = false;
      probe.issued++;
      probe.inFlight++;
      probe.peak = Math.max(probe.peak, probe.inFlight);
      try {
        const result = await rawSend.call(this, message, ...args);
        if (held) {
          const gate = Promise.withResolvers();
          probe.oldSnapshot = result;
          probe.release = gate.resolve;
          await gate.promise;
          probe.released = true;
          if (staleError) throw Error('Synthetic stale status error');
        }
        return result;
      } finally {
        probe.inFlight--;
      }
    };
    new MutationObserver(() => {
      if (
        probe.watchForOldControl &&
        document.querySelector('#session-list')?.textContent.includes('Agent in control')
      )
        probe.staleRenders++;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, staleError);
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();

  const key = join(rig.bridgeState, 'setup-order.json');
  await createSessionKey(key);
  await openFixture(client, key, '/agent');
  const page = await rig.ready();
  const take = setup.getByRole('button', { name: 'Take control', exact: true });
  const back = setup.getByRole('button', { name: 'Hand back to agent', exact: true });
  await take.waitFor();
  await setup.waitForFunction(() => globalThis.refreshProbe.inFlight === 0);
  await setup.evaluate(() => {
    const probe = globalThis.refreshProbe;
    probe.arm = true;
    probe.peak = 0;
    probe.issued = 0;
    probe.notifications = 0;
  });
  await page.evaluate(() => (document.title = 'Before takeover'));
  await setup.waitForFunction(
    () => globalThis.refreshProbe.oldSnapshot?.sessions?.[0]?.control === 'AGENT_CONTROL',
  );

  for (let index = 0; index < 8; index++) {
    const seen = await setup.evaluate(() => globalThis.refreshProbe.notifications);
    await page.evaluate((index) => (document.title = 'Fixture title ' + index), index);
    await setup.waitForFunction((seen) => globalThis.refreshProbe.notifications > seen, seen);
  }
  await take.click();
  await back.waitFor();
  await setup.evaluate(() => {
    const probe = globalThis.refreshProbe;
    probe.watchForOldControl = true;
    probe.release();
  });
  await setup.waitForFunction(
    () => globalThis.refreshProbe.released && globalThis.refreshProbe.inFlight === 0,
  );
  const ordering = await setup.evaluate(() => {
    const probe = globalThis.refreshProbe;
    probe.watchForOldControl = false;
    return {
      staleRenders: probe.staleRenders,
      peakStatusInFlight: probe.peak,
      statusRequests: probe.issued,
      changeNotifications: probe.notifications,
      staleStatusErrorVisible:
        !document.querySelector('#form-error')?.hidden &&
        document.querySelector('#form-error')?.textContent.includes('Synthetic stale status error'),
      retainedHumanControls:
        document.querySelector('#session-list')?.textContent.includes('Your turn') ?? false,
    };
  });
  if (requireOrdered) {
    assert.equal(ordering.staleRenders, 0);
    assert.equal(ordering.peakStatusInFlight, 1);
    assert.equal(ordering.staleStatusErrorVisible, false);
    assert(ordering.retainedHumanControls);
  }
  await page.evaluate(() => (document.title = 'After takeover'));
  await setup.getByText(/After takeover.*Your turn/).waitFor();

  let independentHandoffs = null;
  if (parallelControl) {
    await back.click();
    await take.waitFor();
    const peerKey = join(rig.bridgeState, 'setup-order-peer.json');
    await createSessionKey(peerKey);
    const peer = new Client({ name: 'setup-order-peer-fixture', version: '1' });
    clients.push(peer);
    await openFixture(peer, peerKey, '/peer');
    const firstRow = setup.locator('.session-row').filter({ hasText: 'After takeover' });
    const peerRow = setup.locator('.session-row').filter({ hasText: 'Peer fixture' });
    await peerRow.waitFor();
    await setup.evaluate(() => (globalThis.refreshProbe.armPause = true));
    await firstRow.getByRole('button', { name: 'Take control', exact: true }).click();
    await setup.waitForFunction(() => Boolean(globalThis.refreshProbe.releasePause));
    await peerRow.getByRole('button', { name: 'Take control', exact: true }).click();
    await firstRow.getByText(/Your turn/).waitFor();
    await peerRow.getByText(/Your turn/).waitFor();
    await setup.evaluate(() => {
      const probe = globalThis.refreshProbe;
      probe.staleRenders = 0;
      probe.watchForOldControl = true;
      probe.releasePause();
    });
    await setup.waitForFunction(
      () => globalThis.refreshProbe.pauseReleased && globalThis.refreshProbe.inFlight === 0,
    );
    const stale = await setup.evaluate(() => {
      const probe = globalThis.refreshProbe;
      probe.watchForOldControl = false;
      return probe.staleRenders;
    });
    assert.equal(stale, 0);
    independentHandoffs = 2;
  }

  let recoveredAfterRestart = null;
  if (restart) {
    const internals = await rig.context.newPage();
    await internals.goto('chrome://serviceworker-internals');
    await rig.worker.evaluate(() => (globalThis.setupOrderWorker = true));
    const stop = internals
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(rig.worker.url()).host })
      .getByRole('button', { name: 'Stop', exact: true });
    await stop.click();
    await setup.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
    const worker = rig.context.serviceWorkers().find((entry) => entry.url() === rig.worker.url());
    assert(worker && !(await worker.evaluate(() => Boolean(globalThis.setupOrderWorker))));
    await page.evaluate(() => (document.title = 'Restored fixture'));
    await setup.getByText(/Restored fixture.*Your turn/).waitFor();
    recoveredAfterRestart = true;
  }

  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      ordering,
      latestTitleRendered: true,
      recoveredAfterRestart,
      independentHandoffs,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await Promise.allSettled(clients.map((connection) => connection.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
