// The profile, Chrome tabs, session credentials, and every HTTP request
// belong to this disposable test. No desktop input or live sites.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const lookupFailure = process.argv[2] === '--lookup-failure';
const interrupted = process.argv[2] === '--interrupted-recovery';
const checkpointFailure = process.argv[2] === '--checkpoint-failure';
if (process.argv.length !== (lookupFailure || interrupted || checkpointFailure ? 3 : 2))
  throw Error(
    'Usage: node experiments/browser-restart-move.mjs [--lookup-failure|--interrupted-recovery|--checkpoint-failure]',
  );
const effects = [];
const names = ['returned', 'outside', 'partial', 'peer'];
const visits = [];
const server = createServer((request, response) => {
  if (request.method === 'POST') {
    effects.push(request.url);
    return response.end('ok');
  }
  if (names.includes(request.url.slice(1))) visits.push(request.url.slice(1));
  response.setHeader('Content-Type', 'text/html');
  response.setHeader('Cache-Control', 'no-store');
  response.end(`<button style="position:absolute;left:10px;top:10px;width:180px;height:70px"
    onclick="fetch('/save'+location.pathname,{method:'POST'}).then(()=>this.textContent='Saved')">Save</button>
    <input style="position:absolute;top:140px">`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
const clients = [];
async function connect(key) {
  const client = new Client({ name: 'restart-move', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
      stderr: 'pipe',
    }),
  );
  return (op, args = {}) =>
    client.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 20000 });
}
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 25000, holdWitnessRead: true });
  await rig.call('close');
  const { context, human2, metadata } = rig;
  const setup = await context.newPage();
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await human2.locator('input').fill('untouched draft');
  const keys = {},
    surfaces = {};
  for (const name of names) {
    keys[name] = join(rig.bridgeState, name + '.json');
    await createSessionKey(keys[name]);
    const call = await connect(keys[name]);
    const open = await call('open', { url: origin + '/' + name });
    assert(!open.isError, open.content[0].text);
    surfaces[name] = open.structuredContent.id;
    const shot = await call('screenshot');
    assert(!shot.isError);
  }
  const before = await rig.worker.evaluate(async (surfaces) => {
    globalThis.benchOldWorker = true;
    const { continuity } = await chrome.storage.session.get('continuity');
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    const tabs = {};
    for (const [name, surface] of Object.entries(surfaces)) {
      const owner = continuity.owners.find((s) => s.surfaceId === surface);
      if (!owner?.target) throw Error('Missing initial target proof');
      tabs[name] = owner.tabId;
      if (rules.filter((r) => r.condition.tabIds?.includes(owner.tabId)).length !== 3)
        throw Error('Missing initial browser guards');
    }
    const block = rules.find(
      (r) => r.condition.tabIds?.includes(tabs.partial) && r.action.type === 'block',
    );
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [block.id] });
    return { tabs, windowId: continuity.windowId };
  }, surfaces);
  const internals = await context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  const stop = internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(rig.worker.url()).host })
    .getByRole('button', { name: 'Stop', exact: true });
  async function restart() {
    await stop.click();
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await setup.reload();
    const worker = context.serviceWorkers().find((current) => current.url() === rig.worker.url());
    assert(worker);
    await worker.evaluate(async () => {
      if (globalThis.benchOldWorker) throw Error('Worker did not restart');
      globalThis.benchOldWorker = true;
      const until = performance.now() + 12000;
      while (!globalThis.benchFinishRestore) {
        if (performance.now() > until) throw Error('Worker did not reach the witness read');
        await new Promise((done) => setTimeout(done, 10));
      }
      if (globalThis.benchLane.sessions.size) throw Error('Hold did not precede reconciliation');
    });
    return worker;
  }
  let worker = await restart();
  const held = await worker.evaluate(
    async ({ before, humanWindow, lookupFailure, interrupted, checkpointFailure }) => {
      const until = performance.now() + 12000;
      const lane = globalThis.benchLane;
      const selected = async () =>
        (await chrome.tabs.query({ windowId: humanWindow, active: true }))[0]?.id;
      const first = await selected();
      const detached = new Set();
      const record = (id) => detached.add(id);
      chrome.tabs.onDetached.addListener(record);
      try {
        for (const key of ['returned', 'outside']) {
          const id = before.tabs[key];
          await chrome.tabs.move(id, { windowId: humanWindow, index: -1 });
          while (!detached.has(id)) {
            if (performance.now() > until) throw Error('Missing detach event');
            await new Promise((done) => setTimeout(done, 10));
          }
          if (key === 'returned')
            await chrome.tabs.move(id, { windowId: before.windowId, index: -1 });
        }
      } finally {
        chrome.tabs.onDetached.removeListener(record);
      }
      if (lane.sessions.size) throw Error('Hold did not precede reconciliation');
      // Exercise the actual popup while the API needed for focus proof
      // remains unavailable. Fail three independent metadata reads once.
      const faults = {};
      const restore = [];
      if (interrupted) {
        chrome.debugger.getTargets = async () => {
          faults.targets = (faults.targets ?? 0) + 1;
          throw Error('Synthetic target outage');
        };
      }
      if (checkpointFailure) {
        // Chrome retained the full policy on the moved tabs. A failed
        // cleanup must not make their previous ownership valid again.
        chrome.declarativeNetRequest.updateSessionRules = async () => {
          faults.ruleWrites = (faults.ruleWrites ?? 0) + 1;
          throw Error('Synthetic guard removal failure');
        };
        const set = chrome.storage.session.set.bind(chrome.storage.session);
        chrome.storage.session.set = async (data) => {
          if (!data.continuity) return set(data);
          faults.checkpoints = (faults.checkpoints ?? 0) + 1;
          throw Error('Synthetic checkpoint failure');
        };
      }
      if (lookupFailure) {
        const refuse = (name, api, method, shouldFail) => {
          const get = api[method];
          api[method] = function (...args) {
            if (!shouldFail(...args)) return get.apply(this, args);
            faults[name] = (faults[name] ?? 0) + 1;
            if (name !== 'window') api[method] = get;
            return Promise.reject(Error('Synthetic unavailable ' + name + ' metadata'));
          };
          return () => {
            api[method] = get;
          };
        };
        globalThis.benchAllowWindow = refuse(
          'window',
          chrome.windows,
          'get',
          (id) => id === before.windowId,
        );
        restore.push(
          refuse('tab', chrome.tabs, 'get', (id) => id === before.tabs.peer),
          refuse('targets', chrome.debugger, 'getTargets', () => true),
          refuse('rules', chrome.declarativeNetRequest, 'getSessionRules', () => true),
        );
      }
      let failed = false;
      try {
        await globalThis.benchFinishRestore();
      } catch (error) {
        if (checkpointFailure) {
          if (!faults.checkpoints || !/checkpoint failure|could not save/i.test(error.message))
            throw error;
        } else if (!interrupted || !String(error.message).includes('saved browser targets'))
          throw error;
        failed = true;
      } finally {
        for (const reset of restore) reset();
      }
      await lane.safety.rulesTail;
      return {
        first,
        faults,
        failed,
        owners: lane.sessions.size,
        unchanged: first === (await selected()),
      };
    },
    { before, humanWindow: metadata.humanWindow, lookupFailure, interrupted, checkpointFailure },
  );
  if (interrupted || checkpointFailure) {
    assert(held.failed);
    if (interrupted) {
      assert.equal(held.faults.targets, 2);
      assert.equal(held.owners, 0);
    } else {
      assert(held.faults.checkpoints >= 1 && held.faults.ruleWrites >= 2);
      assert.equal(held.owners, 2);
    }
    assert(held.unchanged);
    assert.equal(effects.length, 0);
    console.log(
      JSON.stringify({
        failedRecovery: true,
        failedReads: held.faults.targets,
        failedCheckpoints: held.faults.checkpoints,
        failedRuleWrites: held.faults.ruleWrites,
        owners: held.owners,
        saves: effects.length,
      }),
    );
    worker = await restart();
    await worker.evaluate(() => globalThis.benchFinishRestore());
  }
  const report = await worker.evaluate(
    async ({ before, humanWindow, first }) => {
      const lane = globalThis.benchLane;
      await lane.safety.rulesTail;
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      const { continuity } = await chrome.storage.session.get('continuity');
      const rows = {};
      for (const [key, id] of Object.entries(before.tabs)) {
        const tab = await chrome.tabs.get(id).catch(() => null);
        const owner = [...lane.sessions.values()].find((s) => s.tabId === id);
        const saved = continuity.owners.find((s) => s.tabId === id);
        rows[key] = {
          preserved: tab?.windowId === (key === 'outside' ? humanWindow : before.windowId),
          rules: rules.filter((r) => r.condition.tabIds?.includes(id)).length,
          control: owner?.control ?? null,
          releaseOnly: owner?.releaseOnly === true,
          saved: Boolean(saved),
        };
      }
      return {
        workerRestarted: true,
        selectionUnchanged:
          first !== undefined &&
          first === (await chrome.tabs.query({ windowId: humanWindow, active: true }))[0]?.id,
        rows,
      };
    },
    { before, humanWindow: metadata.humanWindow, first: held.first },
  );
  if (lookupFailure) report.faults = held.faults;
  if (interrupted || checkpointFailure) report.restarts = 2;
  console.log(JSON.stringify(report));
  if (lookupFailure) {
    assert(report.faults.window >= 2);
    for (const key of ['tab', 'targets', 'rules']) assert.equal(report.faults[key], 1);
    await setup.locator('#recheck-window').waitFor();
    assert(!(await setup.locator('#prepare').isVisible()));
    assert(await setup.locator('#stop-access').isVisible());
    assert.equal(effects.length, 0);
    await worker.evaluate(() => globalThis.benchAllowWindow());
    await setup.locator('#recheck-window').click();
    await setup.locator('#recheck-window').waitFor({ state: 'hidden' });
    console.log(JSON.stringify({ recheckedWindow: true, savesBeforeHandback: effects.length }));
  }
  assert(report.selectionUnchanged);
  const row = (name) =>
    setup.locator('.session-row').filter({ hasText: surfaces[name].slice(0, 8) });
  const handback = row('peer').getByRole('button', { name: 'Hand back to agent', exact: true });
  await handback.waitFor();
  const canHandBack = async (name) =>
    (await row(name).getByRole('button', { name: 'Hand back to agent', exact: true }).count()) > 0;
  const returnedHandback = await canHandBack('returned');
  const partialHandback = await canHandBack('partial');
  if (!checkpointFailure || report.rows.partial.control)
    await row('partial').getByRole('button', { name: 'Release tab to me', exact: true }).click();
  await row('partial').waitFor({ state: 'hidden' });
  const releasedRules = await worker.evaluate(async (id) => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    return rules.filter((rule) => rule.condition.tabIds?.includes(id)).length;
  }, before.tabs.partial);
  assert.equal(releasedRules, 0);
  const reads = {};
  for (const name of ['returned', 'outside', 'partial']) {
    const moved = context.pages().find((page) => page.url() === origin + '/' + name);
    assert(moved);
    reads[name] = await moved.evaluate(() =>
      fetch('/ordinary-read', { signal: AbortSignal.timeout(2500) }).then(
        (response) => response.ok,
        () => false,
      ),
    );
  }
  console.log(JSON.stringify({ returnedHandback, partialHandback, releasedRules, reads }));
  await worker.evaluate(() => globalThis.benchConnect());
  const peer = await connect(keys.peer);
  const refused = await peer('open', { action: 'resume' });
  assert.equal(refused.structuredContent?.code, 'HUMAN_CONTROL');
  await handback.click();
  await row('peer')
    .getByRole('button', { name: 'Hand back to agent', exact: true })
    .waitFor({ state: 'hidden' });
  const recovered = await peer('open', { action: 'resume' });
  assert(!recovered.isError, recovered.content[0].text);
  assert.equal(recovered.structuredContent.id, surfaces.peer);
  const shot = await peer('screenshot');
  assert(!shot.isError);
  const { frame } = JSON.parse(shot.content[1].text);
  const saved = await peer('click', { x: 70, y: 40, frame });
  assert(!saved.isError, saved.content[0].text);
  await context
    .pages()
    .find((page) => page.url() === origin + '/peer')
    .getByText('Saved', { exact: true })
    .waitFor();
  assert.deepEqual(effects, ['/save/peer']);
  assert.deepEqual(visits, names);
  assert.equal(await human2.locator('input').inputValue(), 'untouched draft');
  console.log(
    JSON.stringify({
      peerHandback: true,
      saves: effects.length,
      extraVisits: 0,
      draftPreserved: true,
      physicalInput: 'unmeasured',
    }),
  );
  await peer('close');
  assert(!returnedHandback && !partialHandback);
  assert(Object.values(reads).every(Boolean));
  for (const entry of Object.values(report.rows)) assert(entry.preserved);
  for (const key of ['returned', 'outside']) {
    const entry = report.rows[key];
    assert.equal(entry.control, null);
    assert(!entry.saved);
    assert.equal(entry.rules, 0);
  }
  const { partial, peer: peerState } = report.rows;
  if (checkpointFailure) {
    assert.equal(partial.control, null);
    assert(!partial.saved);
    assert.equal(partial.rules, 0);
  } else {
    assert.equal(partial.control, 'HUMAN_CONTROL');
    assert(partial.releaseOnly);
    assert.equal(partial.rules, 2);
  }
  assert.equal(peerState.control, 'HUMAN_CONTROL');
  assert(peerState.saved && !peerState.releaseOnly);
  assert.equal(peerState.rules, 3);
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  server.close();
}
