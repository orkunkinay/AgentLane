// Two independent stdio owners across idle periods and client restarts.
// Server receipts, selected human tab and synthetic draft are checked separately.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';
import { descendants } from './benchmark/resources.mjs';
import { idleFailure, idleToolError } from './idle-failure.mjs';

const cycles = Number(process.env.AGENTLANE_IDLE_CYCLES ?? 3);
const idleMs = Number(process.env.AGENTLANE_IDLE_MS ?? 1000);
const portEvery = Number(process.env.AGENTLANE_IDLE_PORT_EVERY ?? 0);
assert(Number.isInteger(cycles) && cycles >= 1 && cycles <= 720);
assert(Number.isInteger(idleMs) && idleMs >= 0 && idleMs <= 3600000);
assert(Number.isInteger(portEvery) && portEvery >= 0 && portEvery <= cycles);
const ledger = [];
const server = createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(req.url === '/seed'
      ? { 'Set-Cookie': 'idle=shared; Path=/; HttpOnly; SameSite=Strict' }
      : {}),
  });
  if (req.method === 'POST') {
    ledger.push(req.headers.cookie?.includes('idle=shared') ? req.url : 'unauthenticated');
    return res.end('saved');
  }
  const target = /^\/(left|right)$/.exec(req.url)?.[1];
  if (!target) return res.end('<input aria-label="Human draft">');
  res.end(`<!doctype html><style>button{position:absolute;left:30px;top:40px;width:210px;height:80px}</style>
    <button>Save ${target}</button><script>
    let n=0;
    document.querySelector('button').onclick=async e=>{
      const button=e.currentTarget;
      const turn=++n;
      await fetch('/${target}/'+turn,{method:'POST'});
      button.textContent='Saved '+turn;
    };
    </script>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
const owners = ['left', 'right'].map((name) => ({ name }));
async function connect(owner) {
  const client = new Client({ name: owner.name, version: '1' });
  owner.client = client;
  owner.transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('src/mcp.js')],
    env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: owner.key },
    stderr: 'pipe',
  });
  await client.connect(owner.transport);
}
async function call(owner, op, args = {}) {
  const reply = await owner.client.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
    timeout: 55000,
  });
  if (reply.isError) throw idleToolError(owner.name, op, reply.structuredContent);
  return JSON.parse(reply.content[op === 'screenshot' ? 1 : 0].text);
}
async function recover(owner) {
  const status = await call(owner, 'open', { action: 'status' });
  assert.equal(status.recoveryRequired, true);
  assert.equal(status.surface?.id, owner.surface);
  const resumed = await call(owner, 'open', { action: 'resume' });
  assert.equal(resumed.recovered, true);
  assert.equal(resumed.opened, false);
  assert.equal(resumed.id, owner.surface);
}
async function rotatePort() {
  // Retire this fixture's port through the worker's disconnect path. The
  // host receives EOF. Do not signal processes by a PID read from disk.
  const host = async () => {
    const pid = Number(await readFile(rig.nativePidFile, 'utf8'));
    assert(Number.isSafeInteger(pid) && pid > 0);
    return pid;
  };
  const previous = await host();
  const began = performance.now();
  await rig.worker.evaluate(() => globalThis.benchRetirePort());
  while ((await rig.worker.evaluate(() => globalThis.benchBridge())) !== 'connected') {
    assert(performance.now() - began < 20000, 'Bridge did not reconnect after port retirement');
    await delay(50, undefined, { signal: cancellation.signal });
  }
  assert.notEqual(await host(), previous, 'Expected a replacement native host');
  return Math.round(performance.now() - began);
}
const currentTabs = () =>
  rig.worker.evaluate(() =>
    [...globalThis.benchLane.sessions.values()]
      .map(({ surfaceId, tabId }) => [surfaceId, tabId])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
function memory() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], {
    encoding: 'utf8',
    timeout: 4000,
    maxBuffer: 2 ** 22,
  })
    .trim()
    .split('\n')
    .map((line) => {
      const [pid, ppid, rss] = line.trim().split(/\s+/).map(Number);
      return { pid, ppid, rss };
    });
  const roots = [rig.browserPid, rig.mcpPid, ...owners.map((o) => o.transport.pid)];
  const tree = new Map(roots.flatMap((pid) => descendants(rows, pid)).map((r) => [r.pid, r.rss]));
  return { processes: tree.size, rssKiB: [...tree.values()].reduce((a, b) => a + b, 0) };
}
const cancellation = new AbortController();
const stop = () => cancellation.abort();
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const started = performance.now();
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 15000,
    skipOpen: true,
    retireNativePort: portEvery > 0,
  });
  console.log(
    JSON.stringify({ browser: rig.metadata.browserVersion.product, cycles, idleMs, portEvery }),
  );
  if (portEvery) {
    // Use the real setup form to enable reconnection in the disposable profile.
    await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
    await rig.human2.locator('#origins').fill(origin);
    await rig.human2.locator('#consent').check();
    await rig.human2.locator('#prepare').click();
    await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
    await rig.human2.goto(origin + '/human-two');
  }
  const selected = () =>
    rig.worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0]?.id,
      rig.metadata.humanWindow,
    );
  const humanTab = await selected();
  assert.ok(humanTab);
  const draft = rig.human2.getByRole('textbox');
  await draft.fill('draft');
  for (const owner of owners) {
    owner.key = join(rig.bridgeState, owner.name + '.json');
    await createSessionKey(owner.key);
    await connect(owner);
    const opened = await call(owner, 'open', { url: origin + '/' + owner.name });
    owner.surface = opened.id;
    assert.ok(owner.surface);
  }
  assert.notEqual(owners[0].surface, owners[1].surface);
  const tabs = await currentTabs();
  assert.deepEqual(tabs.map(([id]) => id).sort(), owners.map((o) => o.surface).sort());
  assert.equal(new Set(tabs.map(([, id]) => id)).size, 2);
  for (let round = 1; round <= cycles; round++) {
    const [left, right] = owners;
    // Leave one logical owner disconnected, and vary what survives the idle period.
    const returning = round % 2 ? left : right;
    const restart = round % 3 === 0;
    if (restart) await returning.client.close();
    else assert.equal((await call(returning, 'open', { action: 'release' })).released, true);
    await delay(idleMs, undefined, { signal: cancellation.signal });
    const start = performance.now();
    const replaceHost = portEvery > 0 && round % portEvery === 0;
    const bridgeMs = replaceHost ? await rotatePort() : undefined;
    if (restart) await connect(returning);
    if (replaceHost) await Promise.all(owners.map(recover));
    else await recover(returning);
    const recoveryMs = Math.round(performance.now() - start);
    const work = owners.map(async (owner) => {
      const shot = await call(owner, 'screenshot');
      assert.ok(shot.frame);
      await call(owner, 'click', { frame: shot.frame, x: 110, y: 80 });
    });
    const expectedDraft = 'draft ' + round;
    const outcomes = await Promise.allSettled([...work, draft.fill(expectedDraft)]);
    // A peer may have saved despite a sibling failure. Use the same bounded
    // receipt wait on both paths without replaying either operation.
    for (let i = 0; i < 200 && ledger.length < round * 2; i++) await delay(10);
    try {
      for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
      assert.equal(ledger.length, round * 2);
      assert.deepEqual(ledger.slice(-2).sort(), ['/left/' + round, '/right/' + round]);
      assert.equal(await draft.inputValue(), expectedDraft);
      assert.equal(await selected(), humanTab);
      assert.deepEqual(await currentTabs(), tabs);
    } catch (error) {
      console.error(JSON.stringify(idleFailure(round, outcomes, ledger.slice((round - 1) * 2))));
      throw error;
    }
    console.log(
      JSON.stringify({
        round,
        restart,
        bridgeMs,
        recoveryMs,
        activeMs: Math.round(performance.now() - start),
        elapsedMs: Math.round(performance.now() - started),
        effects: ledger.length,
        ...memory(),
      }),
    );
  }
  for (const owner of owners) assert.equal((await call(owner, 'close')).closed, true);
  assert.equal(ledger.length, cycles * 2);
  console.log(
    JSON.stringify({
      completed: true,
      verifiedEffects: ledger.length,
      physicalInput: 'unmeasured',
    }),
  );
} finally {
  await Promise.allSettled(owners.map((o) => o.client?.close()));
  await rig?.close();
  server.close();
  process.off('SIGTERM', stop);
  process.off('SIGINT', stop);
}
