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
  for (const mode of ['input', 'status', 'opening']) {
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
      if (mode === 'opening') {
        // The tab really detaches and returns before initialization continues.
        // Returning to the original window does not recreate ownership.
        await worker.evaluate((humanWindow) => {
          const lane = globalThis.benchLane;
          const install = lane.safety.installRules.bind(lane.safety);
          lane.safety.installRules = async function (tabId, ...args) {
            lane.safety.installRules = install;
            globalThis.moveProbe = { tabId };
            await install(tabId, ...args);
            await chrome.tabs.move(tabId, { windowId: humanWindow, index: -1 });
            const until = performance.now() + 3000;
            while ([...lane.sessions.values()].some((s) => s.tabId === tabId)) {
              if (performance.now() > until) throw Error('Detach event did not run');
              await new Promise((done) => setTimeout(done, 10));
            }
            await chrome.tabs.move(tabId, { windowId: lane.windowId, index: -1 });
            globalThis.moveProbe.returned = true;
          };
        }, metadata.humanWindow);
        receipt = await open();
        assert(receipt.isError);
      } else {
        const opened = await open();
        assert(!opened.isError);
        const shot = await call('screenshot');
        assert(!shot.isError);
        const { frame } = JSON.parse(shot.content[1].text);
        await worker.evaluate(
          async ({ peerId, humanWindow }) => {
            const lane = globalThis.benchLane;
            const { tabId } = [...lane.sessions.values()].find((s) => s.tabId !== peerId);
            const probe = (globalThis.moveProbe = { tabId });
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
          { peerId, humanWindow: metadata.humanWindow },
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
          const { tabId, returned, deferred } = globalThis.moveProbe;
          if (!(mode === 'opening' ? returned : deferred))
            throw Error('Move control not established');
          const retained = [...lane.sessions.values()].some((s) => s.tabId === tabId);
          if (deferred) lane.tabDetached(tabId);
          await lane.safety.rulesTail;
          const current = await chrome.tabs.get(tabId).catch(() => null);
          const rules = await chrome.declarativeNetRequest.getSessionRules();
          const count = (id) => rules.filter((r) => r.condition.tabIds?.includes(id)).length;
          return {
            mode,
            retained,
            preserved: current?.windowId === (returned ? lane.windowId : humanWindow),
            rules: count(tabId),
            peerRules: count(peerId),
          };
        },
        { peerId, humanWindow: metadata.humanWindow, mode },
      );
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
      !row.retained && row.preserved && row.rules === 0 && row.peerRules === 3,
      JSON.stringify(row),
    );
  }
} finally {
  await rig?.close();
  server.close();
}
