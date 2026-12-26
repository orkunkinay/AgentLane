// Fail just the Chrome window lookup in a disposable worker. Exercise two
// independent stdio owners, one paused for a human on a real staged page.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const flag = process.argv[2] ?? '--input';
assert(process.argv.length <= 3 && ['--input', '--setup'].includes(flag));
const mode = flag.slice(2);
const effects = [];
const server = createServer((req, res) => {
  if (req.method === 'POST') {
    effects.push(req.url);
    return res.end('ok');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><title>Draft</title>
  <input style="position:absolute;top:160px">
  <button style="position:absolute;top:20px;left:20px;width:180px;height:70px">Save</button>
  <script>
    const button = document.querySelector('button');
    const saves = [];
    button.onclick = () => saves.push(
      fetch('/save' + location.pathname, {method:'POST'}).then(() => button.textContent = 'Saved')
    );
    window.drain = () => Promise.all(saves).then(() => saves.length);
  </script>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const peer = new Client({ name: 'window-lookup-test', version: '1' });
const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
let rig;
async function peerCall(op, args = {}) {
  const reply = await peer.callTool({ name: 'lane_' + op, arguments: args });
  assert(!reply.isError, reply.structuredContent?.code);
  return JSON.parse(reply.content[0].text);
}
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 20000,
    sourceRoot,
    skipOpen: true,
    recordExtension: true,
  });
  const { worker, human, human2: popup } = rig;
  const setup = new URL('setup.html', worker.url()).href;
  const draft = human.locator('input');
  await draft.fill('synthetic human draft');
  await popup.setViewportSize({ width: 384, height: 600 });
  await popup.goto(setup);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await popup.goto(origin + '/human-two');
  const selected = () =>
    worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ windowId, active: true })).map((t) => t.id),
      rig.metadata.humanWindow,
    );
  const priorSelection = await selected();
  const key = join(rig.bridgeState, 'held.json');
  await createSessionKey(key);
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(sourceRoot ?? '.', 'src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
      stderr: 'pipe',
    }),
  );
  const primary = await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  const [heldPage, held] = await Promise.all([
    rig.context.waitForEvent('page'),
    peerCall('open', { url: origin + '/held' }),
  ]);
  await heldPage.waitForURL(origin + '/held');
  const handoff = await peerCall('open', { action: 'handoff', reason: 'manual_review' });
  assert.equal(handoff.id, held.id);
  assert.equal(handoff.control, 'HUMAN_CONTROL');
  await heldPage.locator('input').fill('held draft');
  const mapping = () =>
    worker.evaluate(() => {
      const lane = globalThis.benchLane;
      return {
        workspace: lane.workspaceId,
        owners: [...lane.sessions.values()].map((s) => [
          s.tabId,
          s.surfaceId,
          s.control,
          s.controlEpoch,
        ]),
      };
    });
  const before = await mapping();
  assert.equal(before.owners.length, 2);
  const point = { x: 80, y: 50 };
  const shot = await rig.call('screenshot');
  await worker.evaluate(() => {
    const windows = chrome.windows;
    const original = windows.get;
    const id = globalThis.benchLane.windowId;
    let faults = 0;
    windows.get = function (windowId, ...args) {
      if (windowId !== id) return original.call(this, windowId, ...args);
      faults++;
      return Promise.reject(Error('Synthetic transient Chrome window lookup failure'));
    };
    globalThis.restoreWindowLookup = () => {
      windows.get = original;
      return faults;
    };
  });
  const outcome = { mode };
  if (mode === 'input') {
    outcome.input = await rig.call('click', { ...point, frame: shot.frame }).then(
      () => 'accepted',
      (e) => e.name,
    );
  } else {
    await popup.goto(setup);
    await popup.waitForFunction(
      () => !['', 'Checking…'].includes(document.querySelector('#connection-label').textContent),
    );
    outcome.recheck = await popup.locator('#recheck-window').isVisible();
    outcome.prepare = await popup.locator('#prepare').isVisible();
    outcome.stop = await popup.locator('#stop-access').isVisible();
    if (process.env.AGENTLANE_LOOKUP_CAPTURE)
      await writeFile(
        process.env.AGENTLANE_LOOKUP_CAPTURE,
        await popup.screenshot({ fullPage: true }),
        { flag: 'wx', mode: 0o600 },
      );
  }
  outcome.refusals = await worker.evaluate(() => globalThis.restoreWindowLookup());
  const after = await mapping();
  outcome.retainedOwners = after.owners.length;
  outcome.sameWorkspace = before.workspace === after.workspace;
  outcome.liveTabs = [page, heldPage].filter((p) => !p.isClosed()).length;
  outcome.unintendedSaves = await page.evaluate(() => window.drain());
  console.log(JSON.stringify(outcome));
  assert(outcome.refusals > 0);
  assert.equal(outcome.unintendedSaves, 0);
  assert.equal(outcome.liveTabs, 2);
  assert(
    isDeepStrictEqual(after, before),
    'Expected the same workspace, owner and control mapping',
  );
  if (mode === 'input') {
    assert.equal(outcome.input, 'SESSION_RECOVERY_REQUIRED');
    await assert.rejects(rig.call('click', { ...point, frame: shot.frame }), {
      name: 'OBSERVATION_REQUIRED',
    });
    await popup.goto(setup);
  } else {
    assert(outcome.recheck && !outcome.prepare && outcome.stop);
    await popup.locator('#recheck-window').click();
    await popup.locator('#window-unavailable').waitFor({ state: 'hidden' });
  }
  assert.equal((await rig.call('open', { action: 'status' })).surface.id, primary.id);
  const paused = (await peerCall('open', { action: 'status' })).surface;
  assert.equal(paused.id, held.id);
  assert.equal(paused.control, 'HUMAN_CONTROL');
  await popup.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  const receipt = await peerCall('open', {
    action: 'wait',
    surfaceId: held.id,
    interventionId: handoff.intervention.id,
    waitSeconds: 5,
  });
  assert.equal(receipt.state, 'returned');
  assert.equal(await heldPage.locator('input').inputValue(), 'held draft');
  await rig.call('click', { ...point, frame: (await rig.call('screenshot')).frame });
  assert.equal(await page.evaluate(() => window.drain()), 1);
  assert.deepEqual(effects, ['/save/agent']);
  assert.equal(await draft.inputValue(), 'synthetic human draft');
  assert.deepEqual(await selected(), priorSelection);
  await peerCall('close');
  await rig.call('close');
  console.log(
    JSON.stringify({
      mode,
      handback: receipt.state,
      confirmedSaves: effects.length,
      preservedDrafts: 2,
      physicalInput: 'unmeasured',
    }),
  );
} finally {
  await peer.close().catch(() => {});
  await rig?.close();
  server.close();
}
