// End-to-end counterpart to competing-refill.mjs. Use two real MCP owners.
// Check the independent POST ledger before and after the only valid clicks.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE || '.');
const reader = process.argv.includes('--peer-reads');
const effects = [];
const committed = new Map();
const app = createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html',
    'Cache-Control': 'no-store',
    ...(req.url === '/seed'
      ? { 'Set-Cookie': 'fixture=shared; Path=/; HttpOnly; SameSite=Strict' }
      : {}),
  });
  if (req.method === 'POST') {
    committed.set(req.url, performance.now());
    effects.push(req.headers.cookie?.includes('fixture=shared') ? req.url : 'anonymous');
    return res.end('OK');
  }
  const owner = /^\/(first|peer)$/.exec(req.url)?.[1];
  if (!owner) return res.end('<input>');
  res.end(`<button style="position:absolute;left:40px;top:40px;width:200px;height:100px"
    onclick="fetch('/save/${owner}',{method:'POST'})">Save ${owner}</button>`);
});
await new Promise((done) => app.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + app.address().port;
let rig;
const owners = ['first', 'peer'].map((name) => ({
  name,
  client: new Client({ name, version: '1' }),
}));
const [first, peer] = owners;
const call = (owner, op, args = {}) =>
  owner.client.callTool({ name: 'lane_' + op, arguments: args }, undefined, { timeout: 16000 });
async function ok(owner, op, args) {
  const result = await call(owner, op, args);
  assert.ok(!result.isError, owner.name + ' ' + op + ' ' + result.structuredContent?.code);
  return JSON.parse(result.content[op === 'screenshot' ? 1 : 0].text);
}
async function stale(owner) {
  const result = await call(owner, 'click', { frame: randomUUID(), x: 100, y: 90 });
  assert.equal(result.isError, true);
  const refusal = result.structuredContent;
  if (refusal?.code === 'OBSERVATION_REQUIRED') return false;
  assert.equal(refusal?.code, 'RESOURCE_BUSY');
  assert.equal(refusal.mayHaveExecuted, false);
  return refusal.resource;
}
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    sourceRoot: source,
    timeout: 16000,
    resourceMode: 'conserve',
  });
  const selected = () =>
    rig.worker.evaluate(async () =>
      (await chrome.tabs.query({ active: true })).map((tab) => tab.id).sort(),
    );
  const initialSelection = await selected();
  const draft = rig.human2.locator('input');
  await draft.fill('synthetic draft');
  for (const owner of owners) {
    await owner.client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve(source, 'src/mcp.js')],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
        stderr: 'pipe',
      }),
    );
    owner.id = (await ok(owner, 'open', { url: origin + '/' + owner.name })).id;
    assert.ok(owner.id);
  }
  assert.equal((await ok(peer, 'open', { action: 'release' })).released, true);
  await rig.worker.evaluate(async (surfaceId) => {
    const lane = globalThis.benchLane;
    const tab = [...lane.sessions.values()].find((s) => s.surfaceId === surfaceId);
    const deadline = performance.now() + 3000;
    while (!tab?.suspended && performance.now() < deadline)
      await new Promise((r) => setTimeout(r, 10));
    if (!tab?.suspended) throw Error('Peer did not release');
  }, peer.id);
  for (let i = 0; i < 36; i++) assert.equal(await stale(first), false);
  const startResume = performance.now();
  const resumed = await ok(peer, 'open', { action: 'resume' });
  assert.equal(resumed.id, peer.id);
  assert.equal(resumed.recovered, true);
  const resumeMs = Math.round(performance.now() - startResume);
  await rig.worker.evaluate((id) => {
    const lane = globalThis.benchLane;
    const mark = lane.markCapture.bind(lane);
    const run = lane.run.bind(lane);
    let start;
    globalThis.arrivals = [];
    lane.run = (message) => {
      if (message.op === 'screenshot')
        globalThis.arrivals.push({
          owner: lane.sessions.get(message.session)?.surfaceId === id ? 'first' : 'peer',
          ms: Math.round(performance.now() - start),
        });
      return run(message);
    };
    const queued = Promise.withResolvers();
    globalThis.firstQueued = queued.promise;
    lane.markCapture = (session, token) => {
      mark(session, token);
      if (lane.sessions.get(session)?.surfaceId === id) {
        start ??= performance.now();
        queued.resolve(true);
      }
    };
  }, first.id);
  let attempts = 0,
    refusal;
  while (attempts++ < 48 && !(refusal = await stale(peer))) {}
  assert.equal(refusal?.scope, 'shared', 'Peer did not reach the shared limit');
  assert.deepEqual(effects, []);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const readAndSave = async (owner) => {
    const shot = await ok(owner, 'screenshot');
    const screenshotMs = elapsed();
    assert.ok(shot.frame);
    if (reader && owner === peer)
      return { screenshotMs, replyMs: screenshotMs, outcome: 'observed' };
    const result = await call(owner, 'click', { x: 100, y: 90, frame: shot.frame });
    return {
      screenshotMs,
      replyMs: elapsed(),
      outcome: result.isError ? result.structuredContent?.code : 'acknowledged',
    };
  };
  const work = readAndSave(first);
  work.catch(() => {});
  await rig.worker.evaluate(() =>
    Promise.race([
      globalThis.firstQueued,
      new Promise((_, reject) => setTimeout(() => reject(Error('Missing capture fence')), 3000)),
    ]),
  );
  const peerArrivalMs = elapsed();
  const [a, b] = await Promise.all([work, readAndSave(peer)]);
  const expected = reader ? ['/save/first'] : ['/save/first', '/save/peer'];
  for (let i = 0; i < 100 && effects.length < expected.length; i++) await delay(10);
  const arrivals = await rig.worker.evaluate(() => globalThis.arrivals);
  assert.deepEqual(arrivals.map((v) => v.owner).sort(), ['first', 'peer']);
  assert.deepEqual(await selected(), initialSelection);
  for (const [name, result] of [
    ['first', a],
    ['peer', b],
  ]) {
    const at = committed.get('/save/' + name);
    if (at !== undefined) result.committedMs = Math.round(at - start);
  }
  console.log(
    JSON.stringify({
      mode: refusal.mode,
      resumeMs,
      attempts,
      peerArrivalMs,
      reader,
      arrivals,
      first: a,
      peer: b,
      effects: effects.length,
    }),
  );
  assert.equal(a.outcome, 'acknowledged');
  assert.equal(b.outcome, reader ? 'observed' : 'acknowledged');
  assert.deepEqual(effects.sort(), expected);
  assert.equal(await draft.inputValue(), 'synthetic draft');
  for (const owner of owners) await ok(owner, 'close');
} finally {
  await Promise.allSettled(owners.map((o) => o.client.close()));
  await rig?.close();
  app.close();
}
