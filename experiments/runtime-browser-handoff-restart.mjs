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
const requireRetryFence = process.argv.includes('--require-retry-fence');
const verifyHandoffStall = process.argv.includes('--verify-handoff-stall');
assert(!requireRetryFence || requireDurableHandoff);
assert(!verifyHandoffStall || requireRetryFence);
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
  const previousFrame = JSON.parse(ok(await browser(runtime, 'observe')).content[1].text).frame;
  assert(previousFrame);
  const row = rig.human2.locator('.session-row').filter({ hasText: surface.slice(0, 8) });
  if (popup) {
    await row.getByRole('button', { name: 'Take control', exact: true }).click();
    await row.getByRole('button', { name: 'Hand back to agent', exact: true }).waitFor();
  }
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
    if (requireGuidance) assert.match(status.operatorGuidance, /Chrome setup/);
    else assert.equal(status.operatorGuidance, undefined);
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
  if (popup || requireDurableHandoff) {
    assert.equal(resumed.structuredContent?.code, 'HUMAN_CONTROL');
    assert.equal(resumed.structuredContent.mayHaveExecuted, false);
    await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
    await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
    assert.equal(
      ok(await browser(replacement, 'open', { action: 'resume' })).structuredContent.id,
      surface,
    );
    const stale = await browser(replacement, 'point', { frame: previousFrame, x: 10, y: 10 });
    assert.equal(stale.structuredContent?.code, 'OBSERVATION_REQUIRED');
    assert.equal(stale.structuredContent?.mayHaveExecuted, false);
    assert(JSON.parse(ok(await browser(replacement, 'observe')).content[1].text).frame);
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

async function exercisePublicationFailure() {
  const key = join(root, 'publication.json');
  await createSessionKey(key);
  const { client } = await connect(key);
  const { id: surface } = ok(
    await browser(client, 'open', { url: origin + '/document/publication' }),
  ).structuredContent;
  const row = rig.human2.locator('.session-row').filter({ hasText: surface.slice(0, 8) });
  const assistance = (id) =>
    call(client, 'runtime_request_assistance', { adapter: 'browser', id, reason: 'manual_review' });
  registry.db.exec(`CREATE TRIGGER fixture_reject_handoff BEFORE INSERT ON handoff
    WHEN NEW.request='partial' BEGIN SELECT RAISE(ABORT, 'Fixture cannot publish'); END;`);
  try {
    const refusal = await assistance('partial');
    assert.equal(refusal.structuredContent?.code, 'BROWSER_HANDOFF_REGISTRATION_INCOMPLETE');
    assert.equal(refusal.structuredContent.humanActionRequired, true);
    assert.equal(refusal.structuredContent.mayHaveExecuted, true);
    assert(!registry.pendingHandoffs().some((request) => request.request === 'partial'));
    assert.equal((await browser(client, 'observe')).structuredContent?.code, 'HUMAN_CONTROL');
  } finally {
    registry.db.exec('DROP TRIGGER fixture_reject_handoff');
  }
  await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  const staleNavigation = await browser(client, 'navigate', {
    url: origin + '/document/must-not-navigate',
  });
  assert.equal(staleNavigation.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(visits.get('/document/must-not-navigate'), undefined);
  const retry = await assistance('partial');
  const reopenedAfterExplicitReturn = !retry.isError;
  if (requireRetryFence) {
    assert.equal(retry.structuredContent?.code, 'BROWSER_HANDOFF_STATE_CHANGED');
    assert.equal(retry.structuredContent.mayHaveExecuted, false);
    assert(!registry.pendingHandoffs().some((request) => request.request === 'partial'));
    assert.equal(
      ok(await browser(client, 'open', { action: 'status' })).structuredContent.surface.control,
      'AGENT_CONTROL',
    );
  } else {
    const reopened = JSON.parse(ok(retry).content[0].text);
    assert.equal(reopened.state, 'waiting');
    registry.decideHandoff(reopened.agent, reopened.request, 'decline');
    await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
    await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  }
  registry.db.exec(`CREATE TRIGGER fixture_reject_held_handoff BEFORE INSERT ON handoff
    WHEN NEW.request='still-held' BEGIN SELECT RAISE(ABORT, 'Fixture cannot publish'); END;`);
  try {
    const blocked = await assistance('still-held');
    assert.equal(blocked.structuredContent?.code, 'BROWSER_HANDOFF_REGISTRATION_INCOMPLETE');
  } finally {
    registry.db.exec('DROP TRIGGER fixture_reject_held_handoff');
  }
  const statusBefore = ok(await browser(client, 'open', { action: 'status' })).structuredContent
    .surface;
  const completed = JSON.parse(ok(await assistance('still-held')).content[0].text);
  const epoch = await rig.worker.evaluate(
    (id) =>
      [...globalThis.benchLane.sessions.values()].find((entry) => entry.surfaceId === id)
        .controlEpoch,
    surface,
  );
  assert.equal(epoch, statusBefore.controlEpoch);
  registry.decideHandoff(completed.agent, completed.request, 'take');
  registry.decideHandoff(completed.agent, completed.request, 'handback');
  await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  assert.equal(JSON.parse(ok(await assistance('still-held')).content[0].text).state, 'returned');
  const status = ok(await browser(client, 'open', { action: 'status' })).structuredContent.surface;
  assert.equal(status.control, 'AGENT_CONTROL');
  await client.close();
  return {
    chromeHoldSurvivedFailedPublication: true,
    reopenedAfterExplicitReturn,
    heldRetryPreservedChromeEpoch: true,
    returnedRequestDidNotReopenHold: true,
  };
}

async function exerciseLostAcknowledgement() {
  const key = join(root, 'acknowledgement.json');
  await createSessionKey(key);
  const { client } = await connect(key);
  const { id: surface } = ok(
    await browser(client, 'open', { url: origin + '/document/acknowledgement' }),
  ).structuredContent;
  const row = rig.human2.locator('.session-row').filter({ hasText: surface.slice(0, 8) });
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const previous = lane.run.bind(lane);
    const gate = Promise.withResolvers();
    globalThis.releaseAssistanceAck = gate.resolve;
    globalThis.assistanceAckHeld = false;
    lane.run = async (message) => {
      if (message.op !== 'handoff') return previous(message);
      lane.run = previous;
      const result = await previous(message);
      globalThis.assistanceAckHeld = true;
      await gate.promise;
      return result;
    };
  });
  const assist = () =>
    call(client, 'runtime_request_assistance', {
      adapter: 'browser',
      id: 'lost-ack',
      reason: 'manual_review',
    });
  const started = performance.now();
  const pending = assist();
  pending.catch(() => {});
  let timeoutMs;
  try {
    await eventually(
      () => rig.worker.evaluate(() => globalThis.assistanceAckHeld),
      'the interrupted handoff acknowledgement',
    );
    const status = ok(await call(client, 'runtime_status', {}));
    assert.equal(JSON.parse(status.content[0].text).browser, 'connected');
    const fault = await pending;
    timeoutMs = performance.now() - started;
    assert.equal(fault.structuredContent?.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(fault.structuredContent?.mayHaveExecuted, true);
    assert.equal(fault.structuredContent.retrySafe, false);
    assert(!registry.pendingHandoffs().some((request) => request.request === 'lost-ack'));
  } finally {
    await rig.worker.evaluate(() => globalThis.releaseAssistanceAck());
  }
  await row.getByRole('button', { name: 'Hand back to agent', exact: true }).click();
  await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  const retry = await assist();
  assert.equal(retry.structuredContent?.code, 'OPERATION_OUTCOME_UNKNOWN');
  assert.equal(retry.structuredContent.retrySafe, false);
  await row.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  assert(!registry.pendingHandoffs().some((request) => request.request === 'lost-ack'));
  await client.close();
  return { timeoutMs, reopenedAfterLostAcknowledgement: false, localStatusAvailable: true };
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
  const publication = requireDurableHandoff ? await exercisePublicationFailure() : undefined;
  const lostAcknowledgement = verifyHandoffStall ? await exerciseLostAcknowledgement() : undefined;
  console.log(JSON.stringify({ cases, publication, lostAcknowledgement }));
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
