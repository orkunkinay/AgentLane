import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { createRig } from './benchmark/rig.mjs';
const root = await mkdtemp(join(tmpdir(), 'al-targets-')),
  config = join(root, 'config.json');
const signInModule = await readFile(new URL('../integrations/browser/sign-in.js', import.meta.url));
const verifier = randomBytes(32).toString('base64url'),
  state = randomBytes(16).toString('hex'),
  code = randomBytes(16).toString('hex');
const challenge = createHash('sha256').update(verifier).digest('base64url');
let issued = false,
  redeemed = false,
  callback = false;
const app = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture');
  if (path.pathname === '/sign-in.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(signInModule);
    return;
  }
  if (path.pathname === '/sign-in-status') {
    res
      .writeHead(redeemed && req.headers.cookie?.includes('session=fixture') ? 204 : 202, {
        'Cache-Control': 'no-store',
      })
      .end();
    return;
  }
  if (path.pathname === '/manual') {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<button>Sign in</button><output>pending</output><script>
      let child;
      document.querySelector('button').onclick=()=>{child=open('/manual-popup')};
      onmessage=async e=>{if(e.source!==child || e.origin!==location.origin || e.data!=='confirmed')return;
        const r=await fetch('/manual-status'); document.querySelector('output').textContent=await r.text()};
      </script>`);
    return;
  }
  if (path.pathname === '/manual-popup') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      `<button onclick="fetch('/manual-complete',{method:'POST'}).then(r=>{if(r.ok)opener.postMessage('confirmed',location.origin)})">Confirm synthetic sign-in</button>`,
    );
    return;
  }
  if (path.pathname === '/manual-complete' && req.method === 'POST') {
    res.setHeader('Set-Cookie', 'manual=fixture; HttpOnly; SameSite=Strict; Path=/');
    res.end('ok');
    return;
  }
  if (path.pathname === '/manual-status') {
    res.setHeader('Content-Type', 'text/plain');
    res.end(req.headers.cookie?.includes('manual=fixture') ? 'complete' : 'pending');
    return;
  }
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
        "'}).then(r=>{if(r.ok)document.body.textContent='Complete'})\">Complete fixture</button>",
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
      `<output>pending</output><script type="module">import {waitForSignIn} from '/sign-in.js';
       await waitForSignIn('/sign-in-status');document.querySelector("output").textContent="complete";</script>`,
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
let rig, registry;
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
  const control = join(root, 'control');
  registry = new ControlRegistry(control, true);
  await writeFile(config, JSON.stringify({ browser: { companions: true }, control }));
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
  // The synthetic human driver owns this page. AgentLane cannot address it.
  const request = JSON.parse(
    ok(
      await a.callTool({
        name: 'runtime_request_assistance',
        arguments: {
          adapter: 'browser',
          id: 'manual-sign-in',
          reason: 'authentication',
        },
      }),
    ).content[0].text,
  );
  registry.decideHandoff(request.agent, request.request, 'take');
  assert.ok((await exec(a, 'observe')).isError);
  await rig.human2.goto(origin + '/manual');
  const popupWaiting = rig.human2.waitForEvent('popup');
  await rig.human2.getByRole('button').click();
  const popup = await popupWaiting;
  await popup.getByRole('button').click();
  await rig.human2.waitForFunction(
    () => document.querySelector('output').textContent === 'complete',
  );
  await popup.close();
  registry.decideHandoff(request.agent, request.request, 'handback');
  ok(await exec(a, 'observe'));
  ok(await exec(a, 'navigate', { url: origin + '/manual-status' }));
  await primary.waitForFunction(() => document.body.textContent.trim() === 'complete');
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
      callbackWithoutOpenerOrMessaging: true,
      openerFlowViaOperatorHandoff: true,
    }),
  );
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  await rig?.close();
  registry?.close();
  app.close();
  provider.close();
  await rm(root, { recursive: true, force: true });
}
