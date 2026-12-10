import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { createRig } from './benchmark/rig.mjs';
import { reservationOverlay } from './benchmark/reservation-overlay.mjs';

let rig, peer, sourceRoot;
let clicks = 0;
const selective = process.argv.includes('--selective');
const captureArgs = selective ? { benchmarkReserveInput: true } : {};
const server = createServer((req, res) => {
  if (req.method === 'POST') clicks++;
  res.setHeader('Content-Type', 'text/html');
  res.end(
    "<style>button{position:absolute;left:20px;top:20px;width:100px;height:80px}</style><button onclick=\"fetch('/clicked',{method:'POST'})\">Save</button>",
  );
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  sourceRoot = await reservationOverlay(process.cwd(), { selective });
  rig = await createRig(origin, { backend: 'agentlane', sourceRoot, timeout: 15000 });
  async function events() {
    return (await readFile(join(rig.bridgeState, 'reservations.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
  }
  async function reached(reason, baseline) {
    const deadline = performance.now() + 5000;
    do {
      if ((await events()).slice(baseline).includes(reason)) return;
      await delay(30);
    } while (performance.now() < deadline);
    throw Error(`Expected ${reason}, observed: ${(await events()).slice(baseline).join(', ')}`);
  }
  const input = (frame) => rig.call('click', { frame, x: 50, y: 50 });
  if (selective) {
    assert.ok((await rig.call('screenshot')).frame);
    await assert.rejects(events(), { code: 'ENOENT' });
  }
  const capture = () => rig.call('screenshot', captureArgs);
  const original = await capture();
  peer = new Client({ name: 'reservation-boundary-peer', version: '1' });
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(sourceRoot, 'src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  async function peerCall(tool, args = {}) {
    return peer.callTool({ name: 'lane_' + tool, arguments: args });
  }
  assert.ok(!(await peerCall('open', { url: origin + '/peer' })).isError);
  const wrongOwner = await peerCall('click', { frame: original.frame, x: 50, y: 50 });
  assert.ok(wrongOwner.isError);
  assert.equal(wrongOwner.structuredContent.code, 'OBSERVATION_REQUIRED');
  assert.equal((await events()).filter((event) => event === 'used').length, 0);

  let baseline = (await events()).length;
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const owner = [...lane.sessions.values()].find((owner) => owner.frame);
    lane.invalidate(owner.tabId);
  });
  await reached('invalidated', baseline);
  await assert.rejects(input(original.frame));

  const pausedFrame = (await capture()).frame;
  baseline = (await events()).length;
  attentionControl('pause', rig.bridgeState);
  await reached('paused', baseline);
  await assert.rejects(input(pausedFrame));
  attentionControl('resume', rig.bridgeState);

  await capture();
  baseline = (await events()).length;
  await reached('expired', baseline);

  assert.ok(!(await peerCall('screenshot', captureArgs)).isError);
  baseline = (await events()).length;
  await peer.close();
  await reached('disconnected', baseline);

  const finalFrame = (await capture()).frame;
  await input(finalFrame);
  await assert.rejects(input(finalFrame));
  const clickDeadline = performance.now() + 3000;
  while (clicks === 0 && performance.now() < clickDeadline) await delay(20);
  assert.equal(clicks, 1);

  const movedFrame = (await capture()).frame;
  baseline = (await events()).length;
  const tabId = await rig.worker.evaluate(async (windowId) => {
    const owner = [...globalThis.benchLane.sessions.values()].find((candidate) => candidate.frame);
    await chrome.tabs.move(owner.tabId, { windowId, index: -1 });
    return owner.tabId;
  }, rig.metadata.humanWindow);
  await reached('invalidated', baseline);
  await assert.rejects(input(movedFrame));
  assert.equal(
    await rig.worker.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, tabId),
    rig.metadata.humanWindow,
  );
  assert.equal(clicks, 1);
  const trace = await events();
  assert.equal(trace.filter((event) => event === 'used').length, 1);
  console.log(JSON.stringify({ clicks, events: trace }));
} finally {
  await peer?.close();
  await rig?.close();
  if (sourceRoot) await rm(sourceRoot, { recursive: true, force: true });
  await new Promise((done) => server.close(done));
}
