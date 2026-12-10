import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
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
const fixtureControl = randomBytes(16).toString('hex');
let issued = false,
  redeemed = false,
  callback = false,
  deniedDestinationRequests = 0,
  postLimitVisits = 0,
  peerHandoffWrites = 0,
  overlappingHandoffVisits = 0;
let nextAdapterStart;
let observeNextAdapterPid;
let holdNextAdapterInitialize = false;
const app = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture');
  if (path.pathname === '/observe-only-check') deniedDestinationRequests++;
  if (path.pathname === '/after-target-limit') {
    postLimitVisits++;
    app.emit('post-limit-visit');
  }
  if (
    path.pathname.startsWith('/fixture/') &&
    path.searchParams.get('control') !== fixtureControl
  ) {
    res.writeHead(404).end();
    return;
  }
  if (path.pathname === '/fixture/adapter-start') {
    const gate = nextAdapterStart;
    nextAdapterStart = undefined;
    if (!gate) {
      if (observeNextAdapterPid) res.setHeader('X-Fixture-Report-Pid', '1');
      if (holdNextAdapterInitialize) {
        res.setHeader('X-Fixture-Hold-Initialize', '1');
        holdNextAdapterInitialize = false;
      }
      res.writeHead(204).end();
    } else {
      gate.arrived();
      void gate.released.then(() => res.writeHead(204).end());
    }
    return;
  }
  if (path.pathname === '/fixture/adapter-pid') {
    const notify = observeNextAdapterPid;
    observeNextAdapterPid = undefined;
    notify?.(Number(path.searchParams.get('pid')));
    res.writeHead(204).end();
    return;
  }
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
    if (path.searchParams.has('overlapping-handoff')) overlappingHandoffVisits++;
    res.setHeader('Content-Type', 'text/plain');
    res.end(req.headers.cookie?.includes('manual=fixture') ? 'complete' : 'pending');
    return;
  }
  if (path.pathname === '/peer-handoff' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      '<button style="position:absolute;left:0;top:0;width:150px;height:80px" onclick="fetch(location.pathname,{method:\'POST\'})">Record peer work</button>',
    );
    return;
  }
  if (path.pathname === '/peer-handoff' && req.method === 'POST') {
    if (!req.headers.cookie?.includes('session=fixture')) {
      res.writeHead(403).end();
      return;
    }
    peerHandoffWrites++;
    app.emit('peer-handoff-write');
    res.writeHead(204).end();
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
      "<title>Companion sign-in fixture</title><button style=\"position:absolute;left:0;top:0;width:200px;height:80px\" onclick=\"fetch('/redeem',{method:'POST',body:'" +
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
const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
const outageObservation = process.argv.includes('--outage-observation');
const peerHandoff = process.argv.includes('--peer-handoff');
const overlappingHandoff = process.argv.includes('--overlapping-handoff');
const requireOverlapReceipts = process.argv.includes('--require-overlap-receipts');
const overlapReconnect = process.argv.includes('--overlap-reconnect');
const requireRecoveryReceipt = process.argv.includes('--require-recovery-receipt');
assert(!requireOverlapReceipts || overlappingHandoff);
assert(!overlapReconnect || overlappingHandoff);
assert(!requireRecoveryReceipt || overlapReconnect);
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_BROWSER_SOURCE ?? sourceRoot,
    timeout: 30000,
    headed: !!process.env.AGENTLANE_HEADED,
  });
  await rig.call('close');
  if (peerHandoff || overlapReconnect) {
    await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
    await rig.human2.locator('#origins').fill([origin, providerOrigin].join('\n'));
    await rig.human2.locator('#consent').check();
    await rig.human2.locator('#prepare').click();
    await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  } else {
    await rig.worker.evaluate(
      ({ windowId, origins }) => globalThis.benchLane.configure(windowId, origins),
      { windowId: rig.metadata.windowId, origins: [origin, providerOrigin] },
    );
  }
  const control = join(root, 'control');
  registry = new ControlRegistry(control, true);
  await writeFile(config, JSON.stringify({ browser: { companions: true }, control }));
  const preload = join(root, 'hold-adapter-start.mjs');
  await writeFile(
    preload,
    `
    import { StdioClientTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/stdio.js'))};
    const start = StdioClientTransport.prototype.start;
    StdioClientTransport.prototype.start = async function () {
      const response = await fetch(${JSON.stringify(origin + '/fixture/adapter-start?control=' + fixtureControl)}, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw Error('The adapter startup fixture did not release its gate.');
      if (response.headers.has('X-Fixture-Hold-Initialize')) this.onmessage = undefined;
      await start.call(this);
      if (response.headers.has('X-Fixture-Report-Pid')) {
        await fetch(${JSON.stringify(origin + '/fixture/adapter-pid?control=' + fixtureControl + '&pid=')} + this.pid, { signal: AbortSignal.timeout(5000) });
      }
    };
  `,
  );
  async function client() {
    const c = new Client({ name: 'companion-trial', version: '1' });
    clients.push(c);
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', preload, join(sourceRoot ?? '.', 'src/runtime-mcp.js'), config],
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
  const companion = (url, signal) =>
    a.callTool({ name: 'runtime_browser_open_companion', arguments: { url } }, undefined, {
      signal,
    });
  const deniedDestination = origin + '/observe-only-check';
  async function changePrimaryDuringChildStartup(change) {
    const arrival = Promise.withResolvers();
    const release = Promise.withResolvers();
    nextAdapterStart = { arrived: arrival.resolve, released: release.promise };
    const pending = companion(deniedDestination);
    try {
      const reached = await Promise.race([
        arrival.promise.then(() => true),
        delay(5000, false, { ref: false }),
      ]);
      assert(reached, 'The child transport did not reach its startup gate.');
      await change();
    } finally {
      nextAdapterStart = undefined;
      release.resolve();
    }
    return pending;
  }
  const empty = ok(await exec(a, 'open', { action: 'status' }));
  assert.equal(empty.structuredContent.surface, null);
  assert.match((await companion(deniedDestination)).content[0].text, /Open the primary/);
  const opened = ok(await exec(a, 'open', { url: origin + '/agent' }));
  const surface = opened.structuredContent.id;
  const primary = await rig.ready();
  await primary.locator('output').waitFor();
  const setAccess = (access) =>
    rig.worker.evaluate(
      ({ surface, access }) => {
        const lane = globalThis.benchLane;
        const owner = [...lane.sessions.values()].find((entry) => entry.surfaceId === surface);
        lane.setAccess(owner.session, access);
      },
      { surface, access },
    );
  await setAccess('observe');
  const restricted = ok(await exec(a, 'open', { action: 'status' }));
  assert.equal(restricted.structuredContent.surface.access, 'observe');
  ok(await exec(a, 'observe'));
  const nav = await exec(a, 'navigate', { url: deniedDestination });
  assert.equal(nav.structuredContent?.code, 'CAPABILITY_DENIED');
  const blockedCompanion = await companion(deniedDestination);
  assert.equal(blockedCompanion.isError, true);
  assert.equal(blockedCompanion.structuredContent?.code, 'CAPABILITY_DENIED');
  assert.equal(blockedCompanion.structuredContent?.mayHaveExecuted, false);
  assert.match(blockedCompanion.content[0].text, /requires interaction access/);
  assert.equal(deniedDestinationRequests, 0);
  await setAccess('interact');

  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const status = lane.status.bind(lane);
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    globalThis.releaseCompanionStatus = release;
    lane.status = async (...args) => {
      lane.status = status;
      globalThis.companionStatusWaiting = true;
      await gate;
      return status(...args);
    };
  });
  const pending = companion(origin + '/auth?challenge=' + challenge);
  try {
    for (let attempt = 0; ; attempt++) {
      if (await rig.worker.evaluate(() => Boolean(globalThis.companionStatusWaiting))) break;
      assert(attempt < 50, 'Primary status did not reach the browser.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const prematureClose = await exec(a, 'close');
    assert.equal(prematureClose.isError, true);
    assert.equal(prematureClose.structuredContent?.code, 'RESOURCE_BUSY');
    assert.match(prematureClose.content[0].text, /pending companions/);
  } finally {
    await rig.worker.evaluate(() => globalThis.releaseCompanionStatus());
  }
  const { id: child, surfaceId: childSurface } = JSON.parse(ok(await pending).content[0].text);
  assert(childSurface && childSurface !== child && childSurface !== surface);
  const [listedCompanion] = JSON.parse(
    ok(await a.callTool({ name: 'runtime_browser_targets', arguments: {} })).content[0].text,
  );
  assert.equal(listedCompanion.id, child);
  assert.equal(listedCompanion.surfaceId, childSurface);
  assert.ok(callback);
  assert.ok((await exec(b, 'observe', {}, child)).isError);
  assert.ok((await exec(a, 'close')).isError);
  let callbackPage;
  for (let attempt = 0; !callbackPage; attempt++) {
    assert(attempt < 150, 'The companion callback document did not commit.');
    callbackPage = rig.context.pages().find((page) => page.url().startsWith(origin + '/callback?'));
    if (!callbackPage) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await callbackPage.getByRole('button', { name: 'Complete fixture' }).waitFor();
  const frame = JSON.parse(ok(await exec(a, 'observe', {}, child)).content[1].text).frame;
  assert.ok((await exec(a, 'point', { x: 60, y: 30, frame })).isError);
  ok(await exec(a, 'point', { x: 60, y: 30, frame }, child));
  ok(await exec(a, 'observe', {}, child));
  assert.ok(redeemed);
  await primary.waitForFunction(() => document.querySelector('output').textContent === 'complete');
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  const primaryRow = rig.human2.locator('.session-row').filter({ hasText: surface.slice(0, 8) });
  const companionRow = rig.human2
    .locator('.session-row')
    .filter({ hasText: childSurface.slice(0, 8) });
  const handBack = primaryRow.getByRole('button', { name: 'Hand back to agent', exact: true });
  await primaryRow.waitFor();
  async function changePrimaryAfterRead(change) {
    await rig.worker.evaluate(() => {
      const lane = globalThis.benchLane;
      const status = lane.status.bind(lane);
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      globalThis.releaseCompanionRead = release;
      globalThis.companionReadCompleted = false;
      lane.status = async (...args) => {
        lane.status = status;
        const result = await status(...args);
        globalThis.companionReadCompleted = true;
        await gate;
        return result;
      };
    });
    const pending = companion(deniedDestination);
    try {
      for (let attempt = 0; ; attempt++) {
        if (await rig.worker.evaluate(() => globalThis.companionReadCompleted)) break;
        assert(attempt < 100, 'The initial companion status did not complete.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await change();
    } finally {
      await rig.worker.evaluate(() => globalThis.releaseCompanionRead());
    }
    return pending;
  }
  const interruptedOpen = await changePrimaryAfterRead(async () => {
    await primaryRow.getByRole('button', { name: 'Take control', exact: true }).click();
    for (let attempt = 0; ; attempt++) {
      const control = await rig.worker.evaluate((id) => {
        const owner = [...globalThis.benchLane.sessions.values()].find(
          (entry) => entry.surfaceId === id,
        );
        return owner?.control;
      }, surface);
      if (['HANDOFF_PENDING', 'HUMAN_CONTROL'].includes(control)) break;
      assert(attempt < 100, 'Popup takeover did not fence the primary.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  await handBack.waitFor();
  assert.equal(interruptedOpen.structuredContent?.code, 'CAPABILITY_DENIED');
  assert.equal(interruptedOpen.structuredContent?.mayHaveExecuted, false);
  assert.equal(deniedDestinationRequests, 0);
  assert.deepEqual(
    JSON.parse(
      ok(await a.callTool({ name: 'runtime_browser_targets', arguments: {} })).content[0].text,
    ),
    [listedCompanion],
  );
  const popupStatus = ok(await exec(a, 'open', { action: 'status' }));
  assert.equal(popupStatus.structuredContent.surface.id, surface);
  assert.equal(popupStatus.structuredContent.surface.control, 'HUMAN_CONTROL');
  assert.equal((await exec(a, 'observe')).isError, true);
  await companionRow.getByText(/Agent in control/).waitFor();
  ok(await exec(a, 'observe', {}, child));
  assert.match((await companion(deniedDestination)).content[0].text, /requires interaction access/);
  await handBack.click();
  await primaryRow.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  const beforeAccessCycle = ok(await exec(a, 'open', { action: 'status' })).structuredContent
    .surface;
  const accessCycle = await changePrimaryAfterRead(async () => {
    await primaryRow.getByRole('button', { name: 'Observe only', exact: true }).click();
    await primaryRow.getByRole('button', { name: 'Allow interaction', exact: true }).click();
    await primaryRow.getByRole('button', { name: 'Observe only', exact: true }).waitFor();
  });
  assert.equal(accessCycle.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(accessCycle.structuredContent?.mayHaveExecuted, false);
  const afterAccessCycle = ok(await exec(a, 'open', { action: 'status' })).structuredContent
    .surface;
  assert.equal(afterAccessCycle.id, beforeAccessCycle.id);
  assert.equal(afterAccessCycle.control, 'AGENT_CONTROL');
  assert.equal(afterAccessCycle.access, 'interact');
  assert(afterAccessCycle.controlEpoch > beforeAccessCycle.controlEpoch);
  assert.equal(deniedDestinationRequests, 0);
  const readFrame = (reply) => JSON.parse(ok(reply).content[1].text).frame;
  const activeHumanTab = () =>
    rig.worker.evaluate(async (windowId) => {
      const [active] = await chrome.tabs.query({ active: true, windowId });
      return active && { id: active.id, url: active.url };
    }, rig.metadata.humanWindow);
  let childBeforeHandoff, peerFrame, humanTab, syntheticInputMs;
  const peerWork = {};
  if (peerHandoff) {
    const peerUrl = origin + '/peer-handoff';
    const appeared = rig.context.waitForEvent('page');
    ok(await exec(b, 'open', { url: peerUrl }));
    const peerPage = await appeared;
    await peerPage.getByRole('button', { name: 'Record peer work' }).waitFor();
    peerFrame = readFrame(await exec(b, 'observe'));
    assert(peerFrame);
    childBeforeHandoff = readFrame(await exec(a, 'observe', {}, child));
    assert(childBeforeHandoff);
    await rig.human.bringToFront();
    await rig.human.locator('input').fill('synthetic human draft');
    await rig.human.locator('input').press('Home');
    humanTab = await activeHumanTab();
    assert.equal(humanTab?.url, origin + '/seed');
  }
  async function recordPeerWork(phase) {
    const before = peerHandoffWrites;
    const started = performance.now();
    const authored = once(app, 'peer-handoff-write', {
      signal: AbortSignal.timeout(4000),
    }).then(() => performance.now() - started);
    authored.catch(() => {});
    const result = await exec(b, 'point', { x: 60, y: 30, frame: peerFrame });
    const receiptMs = performance.now() - started;
    ok(result);
    peerWork[phase] = { effectMs: await authored, receiptMs };
    assert.equal(peerHandoffWrites, before + 1);
    assert.deepEqual(await activeHumanTab(), humanTab);
  }
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const execute = lane.execute.bind(lane);
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    globalThis.releaseOldObservation = release;
    lane.execute = async (...args) => {
      if (args[0].op !== 'screenshot') return execute(...args);
      lane.execute = execute;
      const result = await execute(...args);
      globalThis.oldObservationWaiting = true;
      await gate;
      return result;
    };
  });
  const oldObservation = exec(a, 'observe');
  const requestBrowserAssistance = () =>
    a.callTool({
      name: 'runtime_request_assistance',
      arguments: { adapter: 'browser', id: 'manual-sign-in', reason: 'authentication' },
    });
  // The synthetic human driver owns this page. AgentLane cannot address it.
  try {
    for (let attempt = 0; ; attempt++) {
      if (await rig.worker.evaluate(() => Boolean(globalThis.oldObservationWaiting))) break;
      assert(attempt < 100, 'Pre-handoff observation did not reach the browser.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const busy = await requestBrowserAssistance();
    assert.equal(busy.isError, true);
    assert.match(busy.content[0].text, /Wait for outstanding adapter operations/);
  } finally {
    await rig.worker.evaluate(() => globalThis.releaseOldObservation());
  }
  const oldView = ok(await oldObservation);
  const request = JSON.parse(ok(await requestBrowserAssistance()).content[0].text);
  const preHandoffHistory = registry.history(request.agent);
  assert.equal(
    preHandoffHistory.filter((entry) => entry.outcome === 'capability refusal').length,
    5,
  );
  assert.equal(preHandoffHistory.filter((entry) => entry.outcome === 'resource refusal').length, 2);
  if (peerHandoff) {
    await recordPeerWork('waiting');
    peerFrame = readFrame(await exec(b, 'observe'));
    assert(peerFrame);
  }
  registry.decideHandoff(request.agent, request.request, 'take');
  assert.ok((await exec(a, 'observe')).isError);
  assert.ok((await exec(a, 'observe', {}, child)).isError);
  if (peerHandoff) {
    const inputStarted = performance.now();
    const input = rig.human
      .locator('input')
      .press('X')
      .then(() => {
        syntheticInputMs = performance.now() - inputStarted;
      });
    await Promise.all([recordPeerWork('humanControl'), input]);
    assert.equal(await rig.human.locator('input').inputValue(), 'Xsynthetic human draft');
    assert.equal(await rig.human.locator('input').evaluate((input) => input.selectionStart), 1);
    ok(await exec(b, 'close'));
  }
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
  if (peerHandoff) {
    for (const [target, outdated] of [
      [undefined, readFrame(oldView)],
      [child, childBeforeHandoff],
    ]) {
      assert(outdated);
      const assertStalePoint = async () => {
        const reply = await exec(a, 'point', { x: 60, y: 30, frame: outdated }, target);
        assert.equal(reply.structuredContent?.code, 'OBSERVATION_REQUIRED');
        assert.equal(reply.structuredContent?.mayHaveExecuted, false);
        assert.match(reply.content[0].text, /after handback/);
      };
      await assertStalePoint();
      ok(await exec(a, 'observe', { format: 'structure' }, target));
      await assertStalePoint();
    }
  }
  if (outageObservation) {
    const writer = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
    try {
      writer.exec('BEGIN IMMEDIATE');
      for (const target of [undefined, child]) {
        const view = ok(await exec(a, 'observe', {}, target));
        assert.equal(view.structuredContent?.observationOnly, true);
        assert.equal(view.structuredContent?.coordination.journal, false);
        assert.equal(JSON.parse(view.content[1].text).frame, undefined);
      }
    } finally {
      writer.close();
    }
  }
  for (const target of [undefined, child]) {
    const staleNavigation = await exec(a, 'navigate', { url: deniedDestination }, target);
    assert.equal(staleNavigation.isError, true);
    assert.equal(staleNavigation.structuredContent?.code, 'OBSERVATION_REQUIRED');
    assert.equal(staleNavigation.structuredContent?.mayHaveExecuted, false);
    assert.match(staleNavigation.content[0].text, /after handback/);
  }
  assert.match((await companion(deniedDestination)).content[0].text, /after handback/);
  assert.equal(deniedDestinationRequests, 0);
  ok(await exec(a, 'observe'));
  assert.equal((await exec(a, 'navigate', { url: deniedDestination }, child)).isError, true);
  const recentHandoffOutcomes = registry
    .history(request.agent)
    .slice(0, 5)
    .map((entry) => entry.outcome);
  assert.deepEqual(recentHandoffOutcomes, [
    'observation required',
    'acknowledged',
    'observation required',
    'observation required',
    'observation required',
  ]);
  ok(await exec(a, 'observe', {}, child));
  ok(await exec(a, 'navigate', { url: origin + '/child-after-handback' }, child));
  ok(await exec(a, 'close', {}, child));
  assert.ok((await exec(a, 'observe', {}, child)).isError);
  ok(await exec(a, 'navigate', { url: origin + '/manual-status' }));
  await primary.waitForFunction(() => document.body.textContent.trim() === 'complete');
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  const takeControl = primaryRow.getByRole('button', { name: 'Take control', exact: true });
  const completedHandback = await changePrimaryDuringChildStartup(async () => {
    await takeControl.click();
    await handBack.click();
    await takeControl.waitFor();
  });
  assert.equal(completedHandback.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(completedHandback.structuredContent?.mayHaveExecuted, false);

  const overlap = [];
  if (overlappingHandoff) {
    for (const releaseFirst of ['runtime', 'popup']) {
      const reconnect = overlapReconnect && releaseFirst === 'runtime';
      const draft = origin + '/overlap-draft';
      if (reconnect) {
        ok(await exec(a, 'navigate', { url: draft }));
        await primary.waitForURL(draft);
      }
      const previous = readFrame(await exec(a, 'observe'));
      assert(previous);
      const id = 'overlap-' + releaseFirst;
      const requested = JSON.parse(
        ok(
          await a.callTool({
            name: 'runtime_request_assistance',
            arguments: { adapter: 'browser', id, reason: 'manual_review' },
          }),
        ).content[0].text,
      );
      assert.equal(requested.state, 'waiting');
      registry.decideHandoff(requested.agent, id, 'take');
      await takeControl.click();
      await handBack.waitFor();
      const ownedTab = () =>
        rig.worker.evaluate(
          (id) =>
            [...globalThis.benchLane.sessions.values()].find((entry) => entry.surfaceId === id)
              ?.tabId,
          surface,
        );
      let tabBefore, bridgeReconnectMs, recovery;
      if (reconnect) {
        tabBefore = await ownedTab();
        assert(Number.isInteger(tabBefore));
        await primary.locator('input').fill('draft retained during reconnect');
        const nativePid = Number((await readFile(rig.nativePidFile, 'utf8')).trim());
        assert(Number.isInteger(nativePid) && nativePid > 0);
        const reconnectStarted = performance.now();
        process.kill(nativePid, 'SIGTERM');
        const reconnectDeadline = performance.now() + 6500;
        for (;;) {
          const currentPid = Number((await readFile(rig.nativePidFile, 'utf8')).trim());
          if (
            currentPid > 0 &&
            currentPid !== nativePid &&
            (await rig.worker.evaluate(() => globalThis.benchBridge())) === 'connected'
          )
            break;
          assert(performance.now() < reconnectDeadline, 'The browser bridge did not reconnect.');
          await delay(20);
        }
        bridgeReconnectMs = performance.now() - reconnectStarted;
        assert.equal(
          JSON.parse(
            ok(await a.callTool({ name: 'runtime_assistance_status', arguments: { id } }))
              .content[0].text,
          ).state,
          'human_control',
        );
        const runtimeHeld = await exec(a, 'observe');
        assert.equal(runtimeHeld.structuredContent?.code, 'HUMAN_HANDOFF_REQUIRED');
        assert.equal(runtimeHeld.structuredContent?.mayHaveExecuted, false);
      }
      const releaseRuntime = () => registry.decideHandoff(requested.agent, id, 'handback');
      const releasePopup = async () => {
        await handBack.click();
        await takeControl.waitFor();
      };
      if (releaseFirst === 'runtime') await releaseRuntime();
      else await releasePopup();
      if (reconnect) {
        const status = ok(await exec(a, 'open', { action: 'status' })).structuredContent.surface;
        assert.equal(status.id, surface);
        assert.equal(status.control, 'HUMAN_CONTROL');
        const resumeHeld = await exec(a, 'open', { action: 'resume' });
        assert(resumeHeld.isError);
        assert.equal(resumeHeld.structuredContent?.code, 'HUMAN_CONTROL');
        assert.equal(resumeHeld.structuredContent?.mayHaveExecuted, false);
        assert.equal(resumeHeld.structuredContent?.humanActionRequired, requireRecoveryReceipt);
        if (requireRecoveryReceipt)
          assert.match(resumeHeld.structuredContent.recovery, /Chrome setup/);
        assert.equal(await ownedTab(), tabBefore);
        assert.equal(primary.url(), draft);
        assert.equal(
          await primary.locator('input').inputValue(),
          'draft retained during reconnect',
        );
        recovery = {
          chromeHoldPreserved: true,
          runtimeHoldPreserved: true,
          exactTabAndDraftPreserved: true,
          bridgeReconnectMs,
          code: resumeHeld.structuredContent.code,
          humanActionRequired: resumeHeld.structuredContent.humanActionRequired,
          recovery: resumeHeld.structuredContent.recovery,
        };
      }
      const refused = await exec(a, 'observe');
      assert(refused.isError);
      const expected = reconnect
        ? 'SESSION_RECOVERY_REQUIRED'
        : releaseFirst === 'runtime'
          ? 'HUMAN_CONTROL'
          : 'HUMAN_HANDOFF_REQUIRED';
      assert.equal(refused.structuredContent?.code, expected);
      assert.equal(refused.structuredContent?.mayHaveExecuted, false);
      assert.equal(refused.structuredContent?.humanActionRequired, !reconnect);
      const history = registry.history(requested.agent)[0];
      assert.equal(history.intent, 'observe');
      if (reconnect) {
        assert.equal(history.outcome, 'failed');
        if (requireRecoveryReceipt)
          assert.match(refused.structuredContent.recovery, /action status/);
      } else if (releaseFirst === 'runtime') {
        assert.equal(
          history.outcome,
          requireOverlapReceipts ? 'browser control refusal' : 'failed',
        );
        if (requireOverlapReceipts)
          assert.match(refused.structuredContent.recovery, /Chrome setup/);
      } else assert.equal(history.outcome, 'human handoff');
      const before = overlappingHandoffVisits;
      const destination = origin + '/manual-status?overlapping-handoff=' + releaseFirst;
      const stillHeld = await exec(a, 'navigate', { url: destination });
      assert(stillHeld.isError);
      assert.equal(stillHeld.structuredContent?.mayHaveExecuted, false);
      assert.equal(overlappingHandoffVisits, before);
      const finalReturn = performance.now();
      if (releaseFirst === 'runtime') await releasePopup();
      else await releaseRuntime();
      if (reconnect) {
        const resumed = ok(await exec(a, 'open', { action: 'resume' })).structuredContent;
        assert.equal(resumed.id, surface);
        assert.equal(resumed.recovered, true);
        assert.equal(await ownedTab(), tabBefore);
      }
      const stalePoint = await exec(a, 'point', { x: 60, y: 30, frame: previous });
      assert.equal(stalePoint.structuredContent?.code, 'OBSERVATION_REQUIRED');
      assert.equal(stalePoint.structuredContent?.mayHaveExecuted, false);
      assert(readFrame(await exec(a, 'observe')));
      ok(await exec(a, 'navigate', { url: destination }));
      await primary.waitForURL(destination);
      assert.equal(overlappingHandoffVisits, before + 1);
      overlap.push({
        releaseFirst,
        remainingCode: expected,
        history: history.outcome,
        recovery: refused.structuredContent.recovery,
        ...(reconnect ? { reconnect: recovery } : {}),
        resumeMs: performance.now() - finalReturn,
      });
    }
  }

  const managedTabsBeforeDispatch = await rig.worker.evaluate(
    () => globalThis.benchLane.sessions.size,
  );
  async function whileCompanionPrepares(change) {
    await rig.worker.evaluate((destination) => {
      const lane = globalThis.benchLane;
      const command = lane.command.bind(lane);
      const gate = Promise.withResolvers();
      globalThis.releaseCompanionNavigation = gate.resolve;
      globalThis.preparingCompanionSurface = null;
      lane.command = async (...args) => {
        if (args[1] === 'Page.navigate' && args[2]?.url === destination) {
          lane.command = command;
          globalThis.preparingCompanionSurface = args[0].surfaceId;
          await gate.promise;
        }
        return command(...args);
      };
    }, deniedDestination);
    const pendingDispatch = companion(deniedDestination);
    try {
      let childSurface;
      for (let attempt = 0; ; attempt++) {
        childSurface = await rig.worker.evaluate(() => globalThis.preparingCompanionSurface);
        if (childSurface) break;
        assert(attempt < 150, 'The prepared child did not reach its first navigation.');
        await delay(20);
      }
      await change(childSurface);
    } finally {
      await rig.worker.evaluate(() => globalThis.releaseCompanionNavigation());
    }
    return pendingDispatch;
  }
  const preventedDispatch = await whileCompanionPrepares(async () => {
    await takeControl.click();
    await handBack.click();
    await takeControl.waitFor();
  });
  assert.equal(preventedDispatch.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(preventedDispatch.structuredContent?.mayHaveExecuted, false);
  assert.equal(deniedDestinationRequests, 0);
  assert.equal(
    await rig.worker.evaluate(() => globalThis.benchLane.sessions.size),
    managedTabsBeforeDispatch,
  );

  const otherSetup = await rig.context.newPage();
  await otherSetup.goto(new URL('setup.html', rig.worker.url()).href);
  const preservedPage = rig.context.waitForEvent('page');
  let preparingRow;
  const interruptedSetup = await whileCompanionPrepares(async (id) => {
    preparingRow = rig.human2.locator('.session-row').filter({ hasText: id.slice(0, 8) });
    await preparingRow.getByRole('button', { name: 'Take control', exact: true }).click();
    await preparingRow.getByText(/Requesting control/).waitFor({ timeout: 3000 });
    const otherRow = otherSetup.locator('.session-row').filter({ hasText: id.slice(0, 8) });
    await otherRow.getByText(/Pausing agent/).waitFor({ timeout: 3000 });
    assert.equal(
      await otherRow.getByRole('button', { name: 'Take control', exact: true }).isDisabled(),
      true,
    );
  });
  assert.equal(interruptedSetup.structuredContent?.code, 'HUMAN_CONTROL');
  assert.equal(interruptedSetup.structuredContent?.mayHaveExecuted, false);
  await preparingRow.getByText('Release this tab to keep working in it.').waitFor();
  assert.equal(await preparingRow.getByRole('button', { name: 'Hand back to agent' }).count(), 0);
  await preparingRow.getByRole('button', { name: 'Release tab to me', exact: true }).click();
  await preparingRow.waitFor({ state: 'detached' });
  assert.equal((await preservedPage).isClosed(), false);
  await otherSetup.close();
  assert.equal(deniedDestinationRequests, 0);

  const changedOwner = await changePrimaryDuringChildStartup(async () => {
    await takeControl.click();
    await primaryRow.getByRole('button', { name: 'Release tab to me', exact: true }).click();
    await primaryRow.waitFor({ state: 'detached' });
    const replacement = ok(await exec(a, 'open', { url: origin + '/replacement-primary' }));
    assert.notEqual(replacement.structuredContent.id, surface);
  });
  assert.equal(changedOwner.structuredContent?.code, 'TARGET_OWNERSHIP_CONFLICT');
  assert.equal(changedOwner.structuredContent?.mayHaveExecuted, false);
  assert.equal(deniedDestinationRequests, 0);
  const initializing = Promise.withResolvers();
  holdNextAdapterInitialize = true;
  observeNextAdapterPid = initializing.resolve;
  const controller = new AbortController();
  const cancelledLaunch = assert.rejects(companion(deniedDestination, controller.signal));
  const initializingPid = await Promise.race([
    initializing.promise,
    delay(5000, null, { ref: false }),
  ]);
  assert(Number.isSafeInteger(initializingPid) && initializingPid > 1);
  const cancellationStarted = performance.now();
  controller.abort();
  await cancelledLaunch;
  for (let attempt = 0; ; attempt++) {
    const targets = ok(await a.callTool({ name: 'runtime_browser_targets', arguments: {} }));
    if (!JSON.parse(targets.content[0].text).length) break;
    assert(attempt < 100, 'Cancelling MCP initialization kept the companion slot occupied.');
    await delay(20);
  }
  const startupCancellationReleaseMs = performance.now() - cancellationStarted;
  for (let attempt = 0; ; attempt++) {
    try {
      process.kill(initializingPid, 0);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      break;
    }
    assert(attempt < 100, 'The cancelled companion adapter process did not exit.');
    await delay(20);
  }
  const cancelledAdapterExitMs = performance.now() - cancellationStarted;
  assert.equal(deniedDestinationRequests, 0);
  const remainingCompanions = ok(
    await a.callTool({ name: 'runtime_browser_targets', arguments: {} }),
  );
  assert.deepEqual(JSON.parse(remainingCompanions.content[0].text), []);
  assert.equal(await primary.locator('body').textContent(), 'complete');
  const startupPid = Promise.withResolvers();
  observeNextAdapterPid = startupPid.resolve;
  const crashPageReady = rig.context.waitForEvent('page');
  const crashCandidate = JSON.parse(
    ok(await companion(origin + '/isolated-child')).content[0].text,
  );
  const childPid = await Promise.race([startupPid.promise, delay(5000, null, { ref: false })]);
  assert(Number.isSafeInteger(childPid) && childPid > 1);
  assert(crashCandidate.id && crashCandidate.surfaceId);
  const crashedRow = rig.human2
    .locator('.session-row')
    .filter({ hasText: crashCandidate.surfaceId.slice(0, 8) });
  await crashedRow.getByText(/Agent in control/).waitFor();
  const crashPage = await crashPageReady;
  await crashPage.waitForURL(origin + '/isolated-child');
  await crashPage.locator('input').fill('draft in the disconnected companion');
  const crashStarted = performance.now();
  process.kill(childPid, 'SIGKILL');
  for (let attempt = 0; ; attempt++) {
    const targets = ok(await a.callTool({ name: 'runtime_browser_targets', arguments: {} }));
    if (!JSON.parse(targets.content[0].text).length) break;
    assert(attempt < 100, 'The exited companion still holds a runtime target.');
    await delay(20);
  }
  const crashedHandleReleaseMs = performance.now() - crashStarted;
  await crashedRow.getByText(/Connection paused/).waitFor();
  const recoveredSlot = JSON.parse(ok(await companion(origin + '/next-child')).content[0].text);
  assert.notEqual(recoveredSlot.id, crashCandidate.id);
  const secondSlot = JSON.parse(ok(await companion(origin + '/isolated-child')).content[0].text);
  const atTargetLimit = await companion(deniedDestination);
  assert(atTargetLimit.isError);
  const latest = registry.history(request.agent).find(({ intent }) => intent === 'companion');
  assert.deepEqual(
    [atTargetLimit.structuredContent?.code, latest?.outcome],
    ['RESOURCE_BUSY', 'resource refusal'],
  );
  assert.equal(atTargetLimit.structuredContent?.retrySafe, true);
  assert.equal(atTargetLimit.structuredContent?.mayHaveExecuted, false);
  const stillOpen = JSON.parse(
    ok(await a.callTool({ name: 'runtime_browser_targets', arguments: {} })).content[0].text,
  );
  assert.deepEqual(
    stillOpen.map(({ id }) => id),
    [recoveredSlot.id, secondSlot.id],
  );
  assert.equal(deniedDestinationRequests, 0);
  ok(await exec(a, 'close', {}, recoveredSlot.id));
  const afterSlotRelease = JSON.parse(
    ok(await companion(origin + '/after-target-limit')).content[0].text,
  );
  if (!postLimitVisits) await once(app, 'post-limit-visit', { signal: AbortSignal.timeout(5000) });
  assert.notEqual(afterSlotRelease.id, recoveredSlot.id);
  ok(await exec(a, 'close', {}, secondSlot.id));
  ok(await exec(a, 'close', {}, afterSlotRelease.id));
  ok(await exec(a, 'close'));
  assert.equal(postLimitVisits, 1);
  assert.equal(deniedDestinationRequests, 0);
  assert.equal(
    await crashPage.locator('input').inputValue(),
    'draft in the disconnected companion',
  );
  console.log(
    JSON.stringify({
      independentTargets: true,
      emptyStatusKeepsPrimaryUnavailable: true,
      observeOnlyStatusAndScreenshotPreserved: true,
      observeOnlyNavigationAndCompanionRefused: true,
      deniedDestinationRequests,
      primaryCloseFencedDuringCompanionStatus: true,
      assistanceWaitedForOutstandingObservation: true,
      popupTakeoverScopedToExactTab: true,
      takeoverDuringStartupRefusedPendingCompanion: true,
      restoredAccessDidNotReuseAnEarlierStartupCheck: true,
      completedHandbackInvalidatedStartup: true,
      completedHandbackInvalidatedPreparedChildNavigation: true,
      humanTakeoverPreservedPreparingChild: true,
      pendingTakeoverVisibleAcrossPopupViews: true,
      releasedPrimarySurvivedReplacement: true,
      crashedAdapterReleasedCompanionHandle: true,
      targetLimitReportedResourceRefusal: true,
      startupCancellationReleaseMs,
      cancelledAdapterExitMs,
      crashedHandleReleaseMs,
      disconnectedCompanionDraftPreserved: true,
      companionIdentifierMatchedPopupRow: true,
      postHandoffNavigationNeedsObservationPerTarget: true,
      outageObservationFenceVerified: outageObservation,
      recentHandoffOutcomes,
      foreignHandleRefused: true,
      foreignFrameRefused: true,
      syntheticAuthenticatedRedirect: true,
      oneTimeRedemption: true,
      separateProviderOrigin: true,
      primaryVerifiedServerState: true,
      callbackWithoutOpenerOrMessaging: true,
      openerFlowViaOperatorHandoff: true,
      ...(overlappingHandoff ? { overlap, overlappingHandoffVisits } : {}),
      ...(peerHandoff
        ? {
            peerHandoffWrites,
            peerWork,
            syntheticInputMs,
            humanTabAndDraftPreservedDuringPeerWork: true,
            preHandoffFramesRejectedAfterStructuredObservation: true,
          }
        : {}),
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
