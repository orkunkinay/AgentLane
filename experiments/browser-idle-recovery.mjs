// Two independent stdio owners across idle periods and client restarts.
// Server receipts, selected human tab and synthetic draft are checked separately.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';
import { descendants } from './benchmark/resources.mjs';

const cycles = Number(process.env.AGENTLANE_IDLE_CYCLES ?? 3);
const idleMs = Number(process.env.AGENTLANE_IDLE_MS ?? 1000);
assert(Number.isInteger(cycles) && cycles >= 1 && cycles <= 720);
assert(Number.isInteger(idleMs) && idleMs >= 0 && idleMs <= 3600000);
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
  if (reply.isError)
    throw Error(owner.name + ' ' + op + ' ' + (reply.structuredContent?.code ?? 'unclassified'));
  return JSON.parse(reply.content[op === 'screenshot' ? 1 : 0].text);
}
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
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000, skipOpen: true });
  console.log(JSON.stringify({ browser: rig.metadata.browserVersion.product, cycles, idleMs }));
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
  for (let round = 1; round <= cycles; round++) {
    const [left, right] = owners;
    // Leave one logical owner disconnected, and vary what survives the idle period.
    const returning = round % 2 ? left : right;
    const restart = round % 3 === 0;
    if (restart) await returning.client.close();
    else assert.equal((await call(returning, 'open', { action: 'release' })).released, true);
    await delay(idleMs, undefined, { signal: cancellation.signal });
    const start = performance.now();
    if (restart) await connect(returning);
    const status = await call(returning, 'open', { action: 'status' });
    assert.equal(status.recoveryRequired, true);
    assert.equal(status.surface?.id, returning.surface);
    const resumed = await call(returning, 'open', { action: 'resume' });
    assert.equal(resumed.recovered, true);
    assert.equal(resumed.id, returning.surface);
    const recoveryMs = Math.round(performance.now() - start);
    const work = owners.map(async (owner) => {
      const shot = await call(owner, 'screenshot');
      assert.ok(shot.frame);
      await call(owner, 'click', { frame: shot.frame, x: 110, y: 80 });
    });
    const expectedDraft = 'draft ' + round;
    const outcomes = await Promise.allSettled([...work, draft.fill(expectedDraft)]);
    for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
    for (let i = 0; i < 200 && ledger.length < round * 2; i++) await delay(10);
    assert.equal(ledger.length, round * 2);
    assert.deepEqual(ledger.slice(-2).sort(), ['/left/' + round, '/right/' + round]);
    assert.equal(await draft.inputValue(), expectedDraft);
    assert.equal(await selected(), humanTab);
    console.log(
      JSON.stringify({
        round,
        restart,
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
