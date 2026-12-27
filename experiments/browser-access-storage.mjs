// A real popup changes an owned tab while Chrome local storage is unavailable.
// Only disposable profiles, loopback documents and synthetic inputs are used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const flags = process.argv.slice(2);
const restrict = flags.includes('--restrict');
const interrupt = flags.includes('--interrupt');
if (flags.length !== Number(restrict) + Number(interrupt))
  throw Error('Usage: node experiments/browser-access-storage.mjs [--restrict] [--interrupt]');
const report = {
  change: restrict ? 'observe' : 'interact',
  interrupt,
  visits: 0,
  writes: 0,
  other: 0,
};
const server = createServer((request, response) => {
  if (request.url === '/seed')
    response.setHeader('Set-Cookie', 'receipt=synthetic; HttpOnly; SameSite=Strict; Path=/');
  if (request.url === '/task') report.visits++;
  if (request.method !== 'GET') {
    if (
      request.method === 'POST' &&
      request.url === '/save' &&
      request.headers.cookie === 'receipt=synthetic'
    )
      report.writes++;
    else report.other++;
    response.end('saved');
    return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.setHeader('Cache-Control', 'no-store');
  response.end(`<title>Permission fixture</title><input>
    <button style="position:absolute;left:20px;top:55px;width:170px;height:60px"
    onclick="fetch('/save',{method:'POST'}).then(()=>this.textContent='Saved')">Save</button>`);
});
let rig, client;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  const { context, human2, metadata } = rig;
  const worker = rig.worker;
  const url = worker.url();
  const internals = await context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  const popup = await context.newPage();
  await popup.goto(new URL('setup.html', url).href);
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const status = () =>
    popup.evaluate(async () => {
      const state = await chrome.runtime.sendMessage({ op: 'status' });
      return state.sessions?.[0];
    });
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  const draft = human2.locator('input');
  await draft.fill('unrelated draft');
  const selected = (current) =>
    current.evaluate(
      async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0].id,
      metadata.humanWindow,
    );
  const before = await selected(worker);
  const key = join(rig.bridgeState, 'saved.json');
  await createSessionKey(key);
  const connect = async () => {
    client = new Client({ name: 'access-storage', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/mcp.js'],
        stderr: 'pipe',
        env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
      }),
    );
  };
  const raw = (op, args = {}) =>
    client.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 15000 });
  const input = async () => {
    const shot = await raw('screenshot');
    assert(!shot.isError);
    const { frame } = JSON.parse(shot.content[1].text);
    assert(frame);
    const count = report.writes;
    const result = await raw('click', { frame, x: 80, y: 90 });
    if (result.isError) return result.structuredContent?.code || 'unclassified';
    for (let i = 0; i < 100 && report.writes === count; i++) await delay(10);
    assert.equal(report.writes, count + 1);
    return 'accepted';
  };
  await connect();
  const opened = await raw('open', { url: origin + '/task' });
  assert(!opened.isError && opened.structuredContent?.id);
  await button('Observe only').waitFor();
  assert(!(await raw('screenshot')).isError);
  if (!restrict) {
    await button('Observe only').click();
    await button('Allow interaction').waitFor();
    assert.equal((await status()).access, 'observe');
    assert.equal(await input(), 'CAPABILITY_DENIED');
  }
  await worker.evaluate(() => {
    const store = chrome.storage.local;
    const set = store.set;
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    globalThis.policyGate = { entered: entered.promise, release: release.resolve };
    store.set = async function (changes) {
      if (!Object.hasOwn(changes, 'accessPolicies')) return set.call(this, changes);
      store.set = set;
      entered.resolve();
      await release.promise;
      throw Error('Synthetic local storage failure');
    };
  });
  await button(restrict ? 'Observe only' : 'Allow interaction').click();
  await worker.evaluate(() =>
    Promise.race([
      globalThis.policyGate.entered,
      new Promise((_, reject) => setTimeout(() => reject(Error('No policy write')), 10000)),
    ]),
  );
  report.pending = (await status()).access;
  report.inputDuringWrite = await input();
  if (!interrupt) {
    await worker.evaluate(() => globalThis.policyGate.release());
    await popup.locator('#form-error:not([hidden])').waitFor();
    report.afterFailure = (await status()).access;
    report.inputAfterFailure = await input();
  }
  const records = await worker.evaluate(async () => {
    const [{ continuity }, { accessPolicies }] = await Promise.all([
      chrome.storage.session.get('continuity'),
      chrome.storage.local.get('accessPolicies'),
    ]);
    const owner = continuity.owners[0];
    return {
      local: accessPolicies?.[owner.session] ?? 'interact',
      witness: owner.access,
      backup: continuity.unsavedPolicies?.[owner.session] === 'observe',
    };
  });
  report.records = records;
  console.log(JSON.stringify(report));
  await internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(url).host })
    .getByRole('button', { name: 'Stop', exact: true })
    .click();
  await client.close();
  client = undefined;
  await popup.reload();
  await button('Hand back to agent').waitFor();
  const next = context.serviceWorkers().find((w) => w.url() === url);
  assert(next && (await next.evaluate(() => !globalThis.policyGate)));
  const held = await status();
  report.restored = held.access;
  report.held = held.control === 'HUMAN_CONTROL' && held.surfaceId === opened.structuredContent.id;
  report.draftPreserved = (await draft.inputValue()) === 'unrelated draft';
  report.selectionPreserved = before === (await selected(next));
  console.log(JSON.stringify(report));
  assert(report.held && report.draftPreserved && report.selectionPreserved);
  assert.deepEqual([report.visits, report.writes, report.other], [1, 0, 0]);
  assert.equal(records.local, restrict ? 'interact' : 'observe');
  assert.equal(records.witness, !restrict && interrupt ? 'interact' : 'observe');
  assert.equal(records.backup, restrict);
  assert.deepEqual([report.pending, report.restored], ['observe', 'observe']);
  assert.equal(report.inputDuringWrite, 'CAPABILITY_DENIED');
  if (!interrupt) {
    assert.equal(report.afterFailure, 'observe');
    assert.equal(report.inputAfterFailure, 'CAPABILITY_DENIED');
  }
  if (restrict) {
    assert.equal(held.accessUnsaved, true);
    await popup
      .getByText('Observe only is active for this browser session.', { exact: false })
      .waitFor();
    await button('Save restriction').click();
  }
  await button('Allow interaction').waitFor();
  assert.equal((await status()).accessUnsaved, false);
  await button('Connect browser').click();
  await popup.locator('#connection-label').getByText('In use', { exact: true }).waitFor();
  await connect();
  const resume = () => raw('open', { action: 'resume' });
  const blocked = await resume();
  assert(blocked.isError);
  report.beforeHandback = blocked.structuredContent?.code;
  assert.equal(report.beforeHandback, 'HUMAN_CONTROL');
  await button('Hand back to agent').click();
  await button('Take control').waitFor();
  const resumed = await resume();
  assert(!resumed.isError && resumed.structuredContent?.id === opened.structuredContent.id);
  report.afterHandback = await input();
  assert.equal(report.afterHandback, 'CAPABILITY_DENIED');
  assert.equal(report.writes, 0);
  await button('Allow interaction').click();
  await button('Observe only').waitFor();
  report.afterGrant = await input();
  assert.equal(report.afterGrant, 'accepted');
  assert.deepEqual([report.visits, report.writes, report.other], [1, 1, 0]);
  assert.equal(await draft.inputValue(), 'unrelated draft');
  assert.equal(before, await selected(next));
  console.log(JSON.stringify(report));
} finally {
  await client?.close();
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
