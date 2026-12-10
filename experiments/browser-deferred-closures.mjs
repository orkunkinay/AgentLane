import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
const clients = [];
let rig, journal, outage;
const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

function result(reply) {
  assert(!reply.isError, reply.content[0]?.text);
  return reply.structuredContent ?? JSON.parse(reply.content.at(-1).text);
}

async function owner(name) {
  const key = join(rig.bridgeState, name + '.json');
  await createSessionKey(key);
  const client = new Client({ name: 'deferred-closure-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(sourceRoot ?? '.', 'src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  const call = (name, arguments_ = {}) =>
    client.callTool({ name: 'lane_' + name, arguments: arguments_ });
  const pageCreated = rig.context.waitForEvent('page');
  const url = `${origin}/${name}`;
  const { id } = result(await call('open', { url }));
  const page = await pageCreated;
  await page.waitForURL(url);
  await page.locator('input').fill(name);
  return { call, id, page };
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot,
    skipOpen: true,
    timeout: 12000,
  });
  await rig.human.locator('input').fill('human draft');
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  const first = await owner('first');
  const second = await owner('second');
  const claimed = await owner('claimed');
  const inspector = await owner('inspector');
  const exactRow = setup.locator('.session-row').filter({ hasText: claimed.id.slice(0, 8) });
  const dbPath = join(rig.bridgeState, 'operations.sqlite');
  journal = new DatabaseSync(dbPath, { readOnly: true });
  const openedCount = journal.prepare('SELECT COUNT(*) AS count FROM sessions WHERE opened=1');
  assert.equal(openedCount.get().count, 4);

  await rig.worker.evaluate((surfaceId) => {
    const lane = globalThis.benchLane;
    const tabEdit = lane.tabEdit.bind(lane);
    const gate = Promise.withResolvers();
    globalThis.releaseClosingTab = gate.resolve;
    lane.tabEdit = async (...args) => {
      if (args[2] && args[3]?.surfaceId === surfaceId) {
        lane.tabEdit = tabEdit;
        globalThis.closeWaiting = true;
        await gate.promise;
      }
      return tabEdit(...args);
    };
  }, claimed.id);
  outage = new DatabaseSync(dbPath);
  outage.exec('BEGIN IMMEDIATE');
  const outageStarted = performance.now();
  const selectedTabs = () =>
    rig.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({ active: true });
      return tabs.map((tab) => tab.id).sort();
    });
  const selectionBeforeInspection = await selectedTabs();
  const inspection = await inspector.call('screenshot');
  assert.equal(inspection.content[0]?.type, 'image');
  const pixels = JSON.parse(inspection.content[1].text);
  assert.equal(pixels.observationOnly, true);
  assert.equal(pixels.coordination.journal, false);
  assert.equal(pixels.frame, undefined);
  assert.equal(pixels.captureRoute, 'target-surface');
  assert.deepEqual(await selectedTabs(), selectionBeforeInspection);
  const structure = result(await inspector.call('screenshot', { format: 'structure' }));
  assert.equal(structure.observationOnly, true);
  assert.equal(structure.coordination.journal, false);
  assert.equal(structure.frame, undefined);
  assert(structure.roles.some(({ role }) => role === 'textbox'));
  for (const args of [{ allowLaneSelection: true }, { guardPoint: { x: 1, y: 1 } }]) {
    const refusedCapture = await inspector.call('screenshot', args);
    assert.equal(refusedCapture.structuredContent?.code, 'BROWSER_JOURNAL_UNAVAILABLE');
    assert.equal(refusedCapture.structuredContent?.mayHaveExecuted, false);
  }
  const pendingClose = claimed.call('close');
  try {
    await rig.worker.evaluate(async () => {
      const deadline = performance.now() + 2000;
      while (!globalThis.closeWaiting) {
        if (performance.now() > deadline) throw Error('The closing tab did not reach its gate.');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
    await exactRow.getByRole('button', { name: 'Take control', exact: true }).click();
    await exactRow.getByText(/Requesting control/).waitFor();
    await rig.worker.evaluate(async (surfaceId) => {
      const lane = globalThis.benchLane;
      const owner = [...lane.sessions.values()].find((session) => session.surfaceId === surfaceId);
      const deadline = performance.now() + 2000;
      while (owner.control !== 'HANDOFF_PENDING') {
        if (performance.now() > deadline) throw Error('The popup did not fence this tab.');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }, claimed.id);
  } finally {
    await rig.worker.evaluate(() => globalThis.releaseClosingTab());
  }
  const refused = await pendingClose;
  assert.equal(refused.structuredContent?.code, 'HUMAN_CONTROL');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  await exactRow.getByText(/Your turn/).waitFor();
  assert.equal(await claimed.page.locator('input').inputValue(), 'claimed');

  const closed = await Promise.all(
    [first, second].map(async (tab) => result(await tab.call('close'))),
  );
  assert(closed.every((reply) => reply.closed && !reply.coordination.journal));
  assert(first.page.isClosed() && second.page.isClosed());
  const safeReads = [];
  for (let probe = 0; probe < 4; probe++) {
    await delay(75);
    const state = result(await claimed.call('open', { action: 'status' }));
    assert.equal(state.surface.id, claimed.id);
    assert.equal(state.surface.control, 'HUMAN_CONTROL');
    assert.equal(state.coordination.journal, false);
    safeReads.push(performance.now() - outageStarted);
  }
  assert.equal(openedCount.get().count, 4);
  outage.exec('ROLLBACK');
  outage.close();
  outage = undefined;
  const resumedAt = performance.now();
  const repaired = result(await claimed.call('open', { action: 'status' }));
  const firstJournaledReadAfterRepairMs = performance.now() - resumedAt;
  assert.equal(repaired.coordination.journal, true);
  assert.equal(openedCount.get().count, 2);
  assert.equal(repaired.surface.id, claimed.id);
  await exactRow.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  await exactRow.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  assert(result(await claimed.call('screenshot')).frame);
  const receiptState = journal.prepare('SELECT state FROM operations WHERE id=?');
  for (const op of ['status', 'structure']) {
    await rig.worker.evaluate(
      ({ surfaceId, op }) => {
        const lane = globalThis.benchLane;
        const run = lane.run.bind(lane);
        const gate = Promise.withResolvers();
        globalThis.releaseReceiptProbe = gate.resolve;
        globalThis.heldReadReceipt = null;
        lane.run = async (request) => {
          const reply = await run(request);
          if (request.op === op && lane.sessions.get(request.session)?.surfaceId === surfaceId) {
            lane.run = run;
            globalThis.heldReadReceipt = request.id;
            await gate.promise;
          }
          return reply;
        };
      },
      { surfaceId: inspector.id, op },
    );
    const pendingRead =
      op === 'status'
        ? inspector.call('open', { action: 'status' })
        : inspector.call('screenshot', { format: 'structure' });
    const heldReceipt = await rig.worker.evaluate(async () => {
      const deadline = performance.now() + 2000;
      while (!globalThis.heldReadReceipt) {
        if (performance.now() > deadline)
          throw Error('The observation reply did not reach its gate.');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return globalThis.heldReadReceipt;
    });
    assert.equal(receiptState.get(heldReceipt)?.state, 'RUNNING');
    outage = new DatabaseSync(dbPath);
    outage.exec('BEGIN IMMEDIATE');
    await rig.worker.evaluate(() => globalThis.releaseReceiptProbe());
    const observation = result(await pendingRead);
    if (op === 'status') assert.equal(observation.surface.id, inspector.id);
    else {
      assert(observation.roles.some(({ role }) => role === 'textbox'));
      assert.equal(observation.frame, undefined);
    }
    assert.equal(observation.coordination.journal, false);
    assert.equal(receiptState.get(heldReceipt)?.state, 'RUNNING');
    outage.exec('ROLLBACK');
    outage.close();
    outage = undefined;
    assert.equal(
      result(await inspector.call('open', { action: 'status' })).coordination.journal,
      true,
    );
    assert.equal(receiptState.get(heldReceipt)?.state, 'FAILED');
  }
  await exactRow.getByRole('button', { name: 'Take control', exact: true }).click();
  await exactRow.getByText(/Your turn/).waitFor();
  await exactRow.getByRole('button', { name: 'Release tab to me', exact: true }).click();
  await exactRow.waitFor({ state: 'detached' });
  assert.equal(await rig.human.locator('input').inputValue(), 'human draft');
  assert.equal(await claimed.page.locator('input').inputValue(), 'claimed');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      takeoverPreservedExactTab: true,
      safelyClosedDuringJournalOutage: closed.length,
      safeStatusReadsMsFromOutageStart: safeReads,
      firstJournaledReadAfterRepairMs,
      deferredMarkersCleared: 2,
      handbackObservation: true,
      readOnlyResultsPreservedAfterReceiptFailure: true,
      pixelsAndRolesDuringOutage: true,
      inspectionDidNotChangeSelection: true,
      frameGrantingOptionsRefused: true,
      humanDraftPreserved: true,
    }),
  );
} finally {
  outage?.close();
  journal?.close();
  await rig?.worker.evaluate(() => globalThis.releaseClosingTab?.()).catch(() => {});
  await rig?.worker.evaluate(() => globalThis.releaseReceiptProbe?.()).catch(() => {});
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
