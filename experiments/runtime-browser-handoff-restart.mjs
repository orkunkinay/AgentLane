import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireGuidance = process.argv.includes('--require-restart-guidance');
const requireDurableHandoff = process.argv.includes('--require-durable-handoff');
const root = await mkdtemp(join(tmpdir(), 'al-runtime-browser-restart-'));
const control = join(root, 'control');
const config = join(root, 'runtime.json');
const registry = new ControlRegistry(control, true);
const clients = [];
const visits = new Map();
const app = createServer((req, res) => {
  visits.set(req.url, (visits.get(req.url) ?? 0) + 1);
  res.setHeader('Content-Type', 'text/html');
  res.end('<input aria-label="Disposable draft">');
});
await new Promise((done) => app.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + app.address().port;
let rig;

async function connect(key) {
  const client = new Client({ name: 'runtime-restart-fixture', version: '1' });
  clients.push(client);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(source, 'src/runtime-mcp.js'), config],
    env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    stderr: 'pipe',
  });
  await client.connect(transport);
  return { client, transport };
}

function call(client, name, arguments_) {
  return client.callTool({ name, arguments: arguments_ }, undefined, { timeout: 8000 });
}

const browser = (client, intent, arguments_ = {}) =>
  call(client, 'runtime_execute', { adapter: 'browser', intent, arguments: arguments_ });

function ok(result) {
  assert(!result.isError, result.content[0].text);
  return result;
}

async function eventually(predicate, description) {
  const deadline = performance.now() + 4500;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await delay(5);
  }
  assert.fail('Runtime restart fixture did not observe ' + description + '.');
}

async function exercise(mode, { popup = false, abrupt = false, expire = false } = {}) {
  const key = join(root, mode + '.json');
  await createSessionKey(key);
  const { client: runtime, transport } = await connect(key);
  const url = origin + '/document/' + mode;
  const { id: surface } = ok(await browser(runtime, 'open', { url })).structuredContent;
  const findPage = () => rig.context.pages().find((page) => page.url() === url);
  await eventually(findPage, 'the owned document');
  const page = findPage();
  const tab = () =>
    rig.worker.evaluate(
      (id) => [...globalThis.benchLane.sessions.values()].find((entry) => entry.surfaceId === id),
      surface,
    );
  const before = (await tab()).tabId;
  const row = rig.human2.locator('.session-row').filter({ hasText: surface.slice(0, 8) });
  const request = JSON.parse(
    ok(
      await call(runtime, 'runtime_request_assistance', {
        adapter: 'browser',
        id: 'review',
        reason: 'manual_review',
      }),
    ).content[0].text,
  );
  registry.decideHandoff(request.agent, 'review', 'take');
  const receipt = JSON.parse(
    ok(await call(runtime, 'runtime_assistance_status', { id: 'review' })).content[0].text,
  );
  for (const status of [request, receipt]) {
    if (requireGuidance)
      assert.match(status.operatorGuidance, /control of that tab in Chrome setup/);
    else assert.equal(status.operatorGuidance, undefined);
  }
  if (popup) {
    await row.getByRole('button', { name: 'Take control', exact: true }).click();
    await row.getByRole('button', { name: 'Hand back to agent', exact: true }).waitFor();
  }
  const held = await browser(runtime, 'observe');
  assert.equal(held.structuredContent?.code, 'HUMAN_HANDOFF_REQUIRED');
  await page.getByRole('textbox').fill('synthetic draft for ' + mode);

  let competingLeaseDenied, distinctPeerAvailable;
  if (mode === 'registryOnly') {
    const { client: contender } = await connect(key);
    const refused = await browser(contender, 'open', { action: 'status' });
    assert.equal(refused.structuredContent?.code, 'SESSION_IN_USE');
    competingLeaseDenied = true;
    await contender.close();
    const peerKey = join(root, 'peer.json');
    await createSessionKey(peerKey);
    const { client: peer } = await connect(peerKey);
    const other = ok(
      await browser(peer, 'open', { url: origin + '/document/peer' }),
    ).structuredContent;
    assert.notEqual(other.id, surface);
    ok(await browser(peer, 'observe'));
    ok(await browser(peer, 'close'));
    await peer.close();
    distinctPeerAvailable = true;
  }

  if (abrupt) {
    // Kill only the runtime process started by this disposable MCP transport.
    const pid = transport.pid;
    assert(Number.isInteger(pid) && pid > 0);
    const closed = new Promise((done) => {
      runtime.onclose = done;
    });
    process.kill(pid, 'SIGKILL');
    await closed;
    assert.equal(registry.controlState(request.agent), 'enabled');
  } else {
    await runtime.close();
    await eventually(
      () => registry.controlState(request.agent) === 'closed',
      'the old runtime close',
    );
  }
  await eventually(async () => (await tab())?.suspended, 'the persistent tab suspension');
  assert.equal(registry.handoffStatus(request.agent, 'review').state, 'human_control');
  if (expire) {
    // Model the ordinary stale-heartbeat threshold without sleeping a minute.
    registry.db
      .prepare('UPDATE agent SET seen=? WHERE id=?')
      .run(Date.now() - 61000, request.agent);
  }
  const started = performance.now();
  const { client: replacement } = await connect(key);
  const status = ok(await browser(replacement, 'open', { action: 'status' })).structuredContent
    .surface;
  assert.equal(status.id, surface);
  const resumed = await browser(replacement, 'open', { action: 'resume' });
  const restartDecisionMs = performance.now() - started;
  const retired = registry.controlState(request.agent);
  const priorHandoffVisible = registry
    .pendingHandoffs()
    .some((row) => row.agent === request.agent && row.request === 'review');
  assert.equal((await tab()).tabId, before);
  assert.equal(page.url(), url);
  assert.equal(visits.get(new URL(url).pathname), 1);
  assert.equal(await page.getByRole('textbox').inputValue(), 'synthetic draft for ' + mode);
  if (popup) {
    assert.equal(resumed.structuredContent?.code, 'HUMAN_CONTROL');
    assert.equal(resumed.structuredContent.mayHaveExecuted, false);
    await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
    await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
    assert.equal(
      ok(await browser(replacement, 'open', { action: 'resume' })).structuredContent.id,
      surface,
    );
  }
  await replacement.close();
  return {
    mode,
    afterRestart: status.control,
    code: resumed.structuredContent?.code ?? null,
    resumedBeforeHandback: !resumed.isError,
    previousRuntimeState: retired ?? 'expired',
    priorHandoffVisible,
    restartDecisionMs,
    originalTabAndDraftPreserved: true,
    restartGuidanceShown: Boolean(receipt.operatorGuidance),
    competingLeaseDenied,
    distinctPeerAvailable,
  };
}

try {
  rig = await createRig(origin, { backend: 'agentlane', sourceRoot: source, timeout: 12000 });
  await rig.call('close');
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await writeFile(config, JSON.stringify({ browser: true, control }), { mode: 0o600 });
  const cases = [];
  cases.push(await exercise('registryOnly'));
  cases.push(await exercise('dualHold', { popup: true }));
  cases.push(await exercise('abruptRegistryOnly', { abrupt: true }));
  cases.push(await exercise('expiredRegistryOnly', { abrupt: true, expire: true }));
  console.log(JSON.stringify({ cases }));
  if (requireDurableHandoff) {
    const earlyReturns = cases.filter((row) => row.resumedBeforeHandback).map((row) => row.mode);
    assert.deepEqual(earlyReturns, [], 'A replacement resumed before operator handback.');
  }
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  registry.close();
  await new Promise((done) => app.close(done));
  await rm(root, { recursive: true, force: true });
}
