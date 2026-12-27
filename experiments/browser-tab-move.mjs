// Delay delivery to the lane, without delaying Chrome's actual movement.
// Every tab and every request belongs to this disposable test profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const effects = [];
const server = createServer((req, res) => {
  if (req.method === 'POST') {
    effects.push(req.url);
    return res.end('ok');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<button style="position:absolute;left:10px;top:10px;width:180px;height:70px"
    onclick="fetch('/save'+location.pathname,{method:'POST'}).then(()=>this.textContent='Saved')">Save</button>
    <input style="position:absolute;top:140px">`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
let rig;
const results = [];
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 20000, sourceRoot });
  const { worker, human2, metadata } = rig;
  const page = await rig.ready();
  const selected = () =>
    worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ windowId, active: true })).map((t) => t.id),
      metadata.humanWindow,
    );
  const selection = await selected();
  await human2.locator('input').fill('untouched draft');
  const peerId = await worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0].tabId);
  for (const mode of [
    'input',
    'status',
    'opening',
    'before-install',
    'before-attach',
    'rule-failure',
    'debugger-failure',
  ]) {
    const client = new Client({ name: 'controlled-move', version: '1' });
    const credential = join(rig.bridgeState, mode + '.json');
    await createSessionKey(credential);
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(sourceRoot ?? '.', 'src/mcp.js')],
          env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: credential },
          stderr: 'pipe',
        }),
      );
      const call = (op, args = {}) => client.callTool({ name: 'lane_' + op, arguments: args });
      const open = () => call('open', { url: origin + '/' + mode });
      let receipt;
      if (mode === 'before-install') {
        // A final rule count of zero cannot distinguish a refused install
        // from an unwanted install followed by a successful retirement.
        await worker.evaluate((humanWindow) => {
          const lane = globalThis.benchLane;
          const api = lane.api.declarativeNetRequest;
          const get = api.getSessionRules;
          const change = api.updateSessionRules;
          api.getSessionRules = async function () {
            api.getSessionRules = get;
            const rules = await get.call(this);
            const { tabId } = [...lane.sessions.values()].find(
              (owner) => owner.operation?.op === 'open' && owner.operation.active,
            );
            const probe = (globalThis.moveProbe = { tabId, installed: 0 });
            probe.restore = () => {
              api.updateSessionRules = change;
            };
            api.updateSessionRules = async function (request) {
              const result = await change.call(this, request);
              probe.installed += (request.addRules ?? []).filter((r) =>
                r.condition.tabIds?.includes(tabId),
              ).length;
              return result;
            };
            await chrome.tabs.move(tabId, { windowId: humanWindow, index: -1 });
            const until = performance.now() + 3000;
            while (lane.ownsTab(tabId)) {
              if (performance.now() > until) throw Error('Detach event did not run');
              await new Promise((done) => setTimeout(done, 10));
            }
            probe.moved = true;
            return rules;
          };
        }, metadata.humanWindow);
        receipt = await open();
        assert(receipt.isError);
      } else if (mode === 'opening' || mode === 'before-attach') {
        // Move after installation, with and without delivery of the detach
        // event. Returning to the window must never recreate ownership.
        await worker.evaluate(
          ({ humanWindow, mode }) => {
            const lane = globalThis.benchLane;
            const install = lane.safety.installRules.bind(lane.safety);
            lane.safety.installRules = async function (tabId, ...args) {
              lane.safety.installRules = install;
              const probe = (globalThis.moveProbe = { tabId });
              await install(tabId, ...args);
              if (mode === 'before-attach') {
                const original = lane.tabDetached;
                const attach = chrome.debugger.attach;
                probe.attachAttempts = 0;
                probe.restore = () => {
                  chrome.debugger.attach = attach;
                  lane.tabDetached = original;
                };
                chrome.debugger.attach = function (target, ...rest) {
                  if (target.tabId === tabId) probe.attachAttempts++;
                  return attach.call(this, target, ...rest);
                };
                lane.tabDetached = function (id) {
                  if (id !== tabId || probe.deferred) return original.call(this, id);
                  probe.deferred = true;
                  return true;
                };
              }
              await chrome.tabs.move(tabId, { windowId: humanWindow, index: -1 });
              const until = performance.now() + 3000;
              while (
                !probe.deferred &&
                [...lane.sessions.values()].some((s) => s.tabId === tabId)
              ) {
                if (performance.now() > until) throw Error('Detach event did not run');
                await new Promise((done) => setTimeout(done, 10));
              }
              if (mode === 'before-attach') return;
              await chrome.tabs.move(tabId, { windowId: lane.windowId, index: -1 });
              globalThis.moveProbe.returned = true;
            };
          },
          { humanWindow: metadata.humanWindow, mode },
        );
        receipt = await open();
        assert(receipt.isError);
      } else {
        const opened = await open();
        assert(!opened.isError);
        const shot = await call('screenshot');
        assert(!shot.isError);
        const { frame } = JSON.parse(shot.content[1].text);
        await worker.evaluate(
          async ({ peerId, humanWindow, mode }) => {
            const lane = globalThis.benchLane;
            const { tabId } = [...lane.sessions.values()].find((s) => s.tabId !== peerId);
            const probe = (globalThis.moveProbe = { tabId });
            if (mode === 'rule-failure') {
              const api = chrome.declarativeNetRequest;
              const ids = (await api.getSessionRules())
                .filter((rule) => rule.condition.tabIds?.includes(tabId))
                .map((rule) => rule.id);
              if (ids.length !== 3) throw Error('Expected all three rules before movement');
              const update = api.updateSessionRules;
              api.updateSessionRules = async function (changes) {
                if (!changes.removeRuleIds?.some((id) => ids.includes(id)))
                  return update.call(this, changes);
                api.updateSessionRules = update;
                probe.rejected = true;
                throw Error('Controlled refusal of the first removal');
              };
            } else if (mode === 'debugger-failure') {
              const detach = chrome.debugger.detach;
              chrome.debugger.detach = async function (target) {
                if (target.tabId !== tabId) return detach.call(this, target);
                chrome.debugger.detach = detach;
                probe.rejected = true;
                throw Error('Controlled refusal of the first debugger detach');
              };
            }
            if (mode.endsWith('-failure')) {
              await chrome.tabs.move(tabId, { windowId: humanWindow, index: -1 });
              const until = performance.now() + 3000;
              while (!probe.rejected) {
                if (performance.now() > until) throw Error('Cleanup attempt not observed');
                await new Promise((done) => setTimeout(done, 10));
              }
              return;
            }
            const original = lane.tabDetached;
            lane.tabDetached = function (id) {
              if (id !== tabId) return original.call(this, id);
              probe.deferred = true;
              return true;
            };
            try {
              await chrome.tabs.move(tabId, { windowId: humanWindow, index: -1 });
              const until = performance.now() + 3000;
              while (!probe.deferred) {
                if (performance.now() > until) throw Error('Detach event not observed');
                await new Promise((done) => setTimeout(done, 10));
              }
            } finally {
              lane.tabDetached = original;
            }
          },
          { peerId, humanWindow: metadata.humanWindow, mode },
        );
        receipt =
          mode === 'input'
            ? await call('click', { frame, x: 70, y: 40 })
            : await call('open', { action: 'status' });
        if (mode === 'input') {
          assert(receipt.isError);
          assert.equal(receipt.structuredContent.code, 'TARGET_OWNERSHIP_CONFLICT');
          assert.equal(receipt.structuredContent.mayHaveExecuted, false);
        } else {
          const status = JSON.parse(receipt.content[0].text);
          assert.equal(status.surface, null);
          assert(!status.surfaceLookupUnavailable);
        }
      }
      const observation = await worker.evaluate(
        async ({ peerId, humanWindow, mode }) => {
          const lane = globalThis.benchLane;
          const { tabId, returned, deferred, rejected, attachAttempts, installed, moved, restore } =
            globalThis.moveProbe;
          restore?.();
          if (
            !(mode === 'before-install'
              ? moved
              : mode === 'opening'
                ? returned
                : mode.endsWith('-failure')
                  ? rejected
                  : deferred)
          )
            throw Error('Move control not established');
          const retained = [...lane.sessions.values()].some((s) => s.tabId === tabId);
          if (deferred) lane.tabDetached(tabId);
          await lane.safety.rulesTail;
          const current = await chrome.tabs.get(tabId).catch(() => null);
          const rules = await chrome.declarativeNetRequest.getSessionRules();
          const count = (id) => rules.filter((r) => r.condition.tabIds?.includes(id)).length;
          return {
            mode,
            attachAttempts,
            installed,
            rejected,
            retained,
            preserved: current?.windowId === (returned ? lane.windowId : humanWindow),
            rules: count(tabId),
            peerRules: count(peerId),
          };
        },
        { peerId, humanWindow: metadata.humanWindow, mode },
      );
      if (mode.endsWith('-failure')) {
        // A moved page must remain usable. A forgotten Fetch interceptor
        // can stall requests even with zero rules and no displayed owner.
        const moved = rig.context.pages().find((p) => p.url() === origin + '/' + mode);
        assert(moved);
        observation.requestCompleted = await moved.evaluate(() =>
          fetch('/ordinary-read', { signal: AbortSignal.timeout(2500) }).then(
            (response) => response.ok,
            () => false,
          ),
        );
      }
      results.push(observation);
      console.log(JSON.stringify(observation));
    } finally {
      await client.close();
    }
  }
  const { frame } = await rig.call('screenshot');
  await rig.call('click', { frame, x: 70, y: 40 });
  await page.getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual(effects, ['/save/agent']);
  assert.equal(await human2.locator('input').inputValue(), 'untouched draft');
  assert.deepEqual(await selected(), selection);
  await rig.call('close');
  console.log(
    JSON.stringify({
      intendedSaves: effects.length,
      selectionAndDraftPreserved: true,
      physicalInput: 'unmeasured',
    }),
  );
  for (const row of results) {
    assert(
      !row.retained &&
        row.preserved &&
        row.rules === 0 &&
        row.peerRules === 3 &&
        (row.mode !== 'before-install' || row.installed === 0) &&
        (!row.mode.endsWith('-failure') || row.requestCompleted) &&
        (row.mode !== 'before-attach' || row.attachAttempts === 0),
      JSON.stringify(row),
    );
  }
} finally {
  await rig?.close();
  server.close();
}
