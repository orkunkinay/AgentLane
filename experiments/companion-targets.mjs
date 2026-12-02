import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
const root = await mkdtemp(join(tmpdir(), 'al-targets-')),
  config = join(root, 'config.json');
const verifier = randomBytes(32).toString('base64url'),
  state = randomBytes(16).toString('hex'),
  code = randomBytes(16).toString('hex');
const challenge = createHash('sha256').update(verifier).digest('base64url');
let issued = false,
  redeemed = false,
  callback = false;
const app = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture');
  if (path.pathname === '/seed') {
    res.setHeader('Set-Cookie', 'session=fixture; HttpOnly; SameSite=Lax; Path=/');
  }
  if (path.pathname === '/auth') {
    if (
      !req.headers.cookie?.includes('session=fixture') ||
      path.searchParams.get('challenge') !== challenge
    ) {
      res.writeHead(403).end();
      return;
    }
    res
      .writeHead(302, {
        Location: providerOrigin + '/authorize?challenge=' + challenge + '&state=' + state,
      })
      .end();
    return;
  }
  if (path.pathname === '/callback') {
    callback =
      issued && path.searchParams.get('state') === state && path.searchParams.get('code') === code;
    if (!callback) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(
      "<button style=\"position:absolute;left:0;top:0;width:200px;height:80px\" onclick=\"fetch('/redeem',{method:'POST',body:'" +
        verifier +
        "'}).then(r=>{if(r.ok)new BroadcastChannel('fixture-refresh').postMessage('refresh')})\">Complete fixture</button>",
    );
    return;
  }
  if (path.pathname === '/redeem') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (
        !callback ||
        redeemed ||
        createHash('sha256').update(Buffer.concat(chunks)).digest('base64url') !== challenge
      ) {
        res.writeHead(403).end();
        return;
      }
      redeemed = true;
      res.end('ok');
    });
    return;
  }
  if (path.pathname === '/status') {
    res.end(redeemed && req.headers.cookie?.includes('session=fixture') ? 'complete' : 'pending');
    return;
  }
  if (path.pathname === '/agent') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      '<output>pending</output><script>const channel=new BroadcastChannel("fixture-refresh");channel.onmessage=async()=>{document.querySelector("output").textContent=await (await fetch("/status")).text()};</script>',
    );
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<input value="unchanged">');
});
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + app.address().port;
const provider = createServer((req, res) => {
  const u = new URL(req.url, 'http://fixture');
  if (
    issued ||
    u.pathname !== '/authorize' ||
    u.searchParams.get('challenge') !== challenge ||
    u.searchParams.get('state') !== state
  ) {
    res.writeHead(403).end();
    return;
  }
  issued = true;
  res.writeHead(302, { Location: origin + '/callback?state=' + state + '&code=' + code }).end();
});
await new Promise((r) => provider.listen(0, '127.0.0.1', r));
const providerOrigin = 'http://127.0.0.1:' + provider.address().port;
let rig;
const clients = [];
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 30000,
    headed: !!process.env.AGENTLANE_HEADED,
  });
  await rig.call('close');
  await rig.worker.evaluate(
    ({ windowId, origins }) => globalThis.benchLane.configure(windowId, origins),
    { windowId: rig.metadata.windowId, origins: [origin, providerOrigin] },
  );
  await writeFile(config, JSON.stringify({ browser: { companions: true } }));
  async function client() {
    const c = new Client({ name: 'companion-trial', version: '1' });
    clients.push(c);
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/runtime-mcp.js', config],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
      }),
    );
    return c;
  }
  const a = await client(),
    b = await client();
  const exec = (client, intent, args = {}, target) =>
    client.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'browser', intent, arguments: args, ...(target ? { target } : {}) },
    });
  function ok(r) {
    assert.ok(!r.isError, r.content[0]?.text);
    return r;
  }
  ok(await exec(a, 'open', { url: origin + '/agent' }));
  const primary = rig.context.pages().find((p) => p.url() === origin + '/agent');
  assert.ok(primary);
  await primary.locator('output').waitFor();
  const child = JSON.parse(
    ok(
      await a.callTool({
        name: 'runtime_browser_open_companion',
        arguments: { url: origin + '/auth?challenge=' + challenge },
      }),
    ).content[0].text,
  ).id;
  assert.ok(callback);
  assert.ok((await exec(b, 'observe', {}, child)).isError);
  assert.ok((await exec(a, 'close')).isError);
  const frame = JSON.parse(ok(await exec(a, 'observe', {}, child)).content[1].text).frame;
  assert.ok((await exec(a, 'point', { x: 60, y: 30, frame })).isError);
  ok(await exec(a, 'point', { x: 60, y: 30, frame }, child));
  ok(await exec(a, 'observe', {}, child));
  assert.ok(redeemed);
  await primary.waitForFunction(() => document.querySelector('output').textContent === 'complete');
  ok(await exec(a, 'close', {}, child));
  assert.ok((await exec(a, 'observe', {}, child)).isError);
  ok(await exec(a, 'close'));
  console.log(
    JSON.stringify({
      independentTargets: true,
      foreignHandleRefused: true,
      foreignFrameRefused: true,
      syntheticAuthenticatedRedirect: true,
      oneTimeRedemption: true,
      separateProviderOrigin: true,
      primaryVerifiedServerState: true,
    }),
  );
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  await rig?.close();
  app.close();
  provider.close();
  await rm(root, { recursive: true, force: true });
}
