// Independent clients and an HTTP barrier, all in one disposable profile.
// Release only after the peer completed or a bounded control wait expired.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
const count = Number(process.argv[2] ?? 3);
assert(process.argv.length <= 3 && Number.isInteger(count) && count > 0 && count <= 12);
const effects = [];
const visits = [];
const receipts = [];
const authenticated = [];
const html = `<input type=text style="position:absolute;top:150px"><button style="position:absolute;top:10px;left:10px;height:70px;width:160px"
onclick="fetch('/save'+location.pathname,{method:'POST'}).then(()=>this.textContent='Saved')">Save</button>`;
let gate, rig;
const server = createServer((req, res) => {
  if (req.url === '/seed')
    res.setHeader('Set-Cookie', 'fixture=shared; Path=/; HttpOnly; SameSite=Strict');
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    effects.push({
      method: req.method,
      path: req.url,
      signedIn: req.headers.cookie === 'fixture=shared',
    });
    return res.end('ok');
  }
  if (/^\/(fast|slow)\//.test(req.url)) {
    visits.push(req.url);
    authenticated.push(req.headers.cookie === 'fixture=shared');
    if (req.url === gate?.slow && !gate.response) {
      gate.response = res;
      gate.start = performance.now();
      gate.arrived.resolve();
      return;
    }
    if (req.url === gate?.fast) gate.requestMs = Math.round(performance.now() - gate.start);
  }
  res.end(html);
});
const clients = [];
async function client() {
  const c = new Client({ name: 'open-order', version: '1' });
  clients.push(c);
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
      stderr: 'pipe',
    }),
  );
  return async (op, args = {}) => {
    const r = await c.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
      timeout: 20000,
    });
    assert(!r.isError, r.structuredContent?.code);
    return op === 'screenshot'
      ? JSON.parse(r.content[1].text)
      : (r.structuredContent ?? JSON.parse(r.content[0].text));
  };
}
const release = (reason) => {
  if (!gate?.response || gate.released) return;
  gate.released = reason;
  gate.releaseMs = Math.round(performance.now() - gate.start);
  gate.response.end(html);
};
let watchdog;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', timeout: 20000, recordExtension: true });
  const { worker, metadata, human2 } = rig;
  const status = () =>
    worker.evaluate(
      async (humanWindow) => ({
        selected: (await chrome.tabs.query({ windowId: humanWindow, active: true }))[0]?.id,
        owners: Array.from(globalThis.benchLane.sessions.values(), (s) => [s.surfaceId, s.tabId]),
      }),
      metadata.humanWindow,
    );
  const before = await status();
  assert.equal(before.owners.length, 1);
  assert(Number.isSafeInteger(before.selected));
  await human2.locator('input').fill('kept synthetic draft');
  const peers = await Promise.all([client(), client()]);
  for (let round = 1; round <= count; round++) {
    const slow = peers[round % 2],
      fast = peers[(round + 1) % 2];
    gate = { slow: '/slow/' + round, fast: '/fast/' + round, arrived: Promise.withResolvers() };
    const opening = slow('open', { url: origin + gate.slow });
    await Promise.race([
      gate.arrived.promise,
      opening.then(() => {
        throw Error('Missing delayed response');
      }),
    ]);
    watchdog = setTimeout(() => release('deadline'), 4000);
    const elapsed = () => Math.round(performance.now() - gate.start);
    const shot = rig.call('screenshot').then((r) => {
      gate.neighborShotMs = elapsed();
      return r;
    });
    const completed = (async () => {
      const opened = await fast('open', { url: origin + gate.fast });
      gate.fastOpenMs = elapsed();
      const during = await status();
      assert.equal(during.selected, before.selected);
      assert.equal(during.owners.length, 3);
      for (const field of [0, 1]) assert.equal(new Set(during.owners.map((o) => o[field])).size, 3);
      assert(during.owners.some(([id]) => id === opened.id));
      const frame = await fast('screenshot');
      await fast('click', { frame: frame.frame, x: 80, y: 40 });
      const page = rig.context.pages().find((p) => p.url() === origin + gate.fast);
      assert(page);
      await page.getByText('Saved', { exact: true }).waitFor();
      assert((await fast('close')).closed);
      gate.fastDoneMs = elapsed();
    })();
    const [, image] = await Promise.all([completed, shot]);
    assert(image.frame);
    release('peers');
    clearTimeout(watchdog);
    const opened = await opening;
    assert(opened.id);
    assert((await slow('close')).closed);
    assert.deepEqual(await status(), before);
    assert.equal(await human2.locator('input').inputValue(), 'kept synthetic draft');
    assert.equal(effects.length, round);
    assert.deepEqual(effects.at(-1), { method: 'POST', path: '/save' + gate.fast, signedIn: true });
    assert.deepEqual(visits.slice(-2), [gate.slow, gate.fast]);
    const { requestMs, fastOpenMs, neighborShotMs, fastDoneMs, released, releaseMs } = gate;
    receipts.push({
      round,
      requestMs,
      fastOpenMs,
      neighborShotMs,
      fastDoneMs,
      released,
      releaseMs,
    });
  }
  assert.equal(visits.length, 2 * count);
  assert(authenticated.every(Boolean));
  await rig.call('close');
  assert.equal((await status()).owners.length, 0);
  console.log(
    JSON.stringify({
      chrome: metadata.browserVersion.product,
      node: process.version,
      owners: 3,
      authenticatedLoads: visits.length,
      saves: effects.length,
      remainingOwners: 0,
      draftPreserved: true,
      selectionPreserved: true,
      physicalInput: 'unmeasured',
      holdLimitMs: 4000,
      completedBeforeRelease: receipts.filter((r) => r.released === 'peers').length,
      receipts,
    }),
  );
  assert(
    receipts.every((r) => r.released === 'peers'),
    'A held initial navigation delayed peer work',
  );
} finally {
  clearTimeout(watchdog);
  release('cleanup');
  await Promise.allSettled(clients.map((c) => c.close()));
  await rig?.close();
  server.close();
}
