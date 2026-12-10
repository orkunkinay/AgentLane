import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { ControlRegistry } from '../src/control-registry.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const ordinaryLimit = 64;
const peers = [];
const clients = [];
const visits = new Map();
const fixture = createServer((request, response) => {
  visits.set(request.url, (visits.get(request.url) ?? 0) + 1);
  fixture.emit('visit');
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig, registry, journal;

async function connect(script, args = [], sessionFile) {
  const client = new Client({ name: 'active-companion-pressure', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(source, 'src', script), ...args],
      env: {
        AGENTLANE_STATE_DIR: rig.bridgeState,
        ...(sessionFile ? { AGENTLANE_SESSION_FILE: sessionFile } : {}),
      },
    }),
  );
  return client;
}

async function resident() {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  const peer = { socket, closed: once(socket, 'close') };
  peers.push(peer);
  socket.on('error', () => {});
  await once(socket, 'connect', { signal: AbortSignal.timeout(3000) });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  let sequence = 0;
  peer.call = async (op) => {
    const id = String(sequence++);
    const next = AbortSignal.timeout(10000);
    const reply = once(lines, 'line', { signal: next });
    socket.write(JSON.stringify({ id, op }) + '\n');
    const frame = JSON.parse((await reply)[0]);
    assert.equal(frame.id, id);
    return frame;
  };
  return peer;
}

function ok(reply) {
  assert(!reply.isError, reply.content[0]?.text);
  return reply.structuredContent;
}

const open = (client, arguments_) => client.callTool({ name: 'lane_open', arguments: arguments_ });

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    skipOpen: true,
    timeout: 12000,
  });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human.locator('input').fill('keep this synthetic draft');
  const selection = () =>
    rig.worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ active: true, windowId }))[0]?.id,
      rig.metadata.humanWindow,
    );
  const selectedHumanTab = await selection();
  assert(Number.isInteger(selectedHumanTab));

  const owners = [];
  for (let i = 0; i < 3; i++) {
    const key = join(rig.bridgeState, `return-${i}.json`);
    await createSessionKey(key);
    const first = await connect('mcp.js', [], key);
    const surface = ok(await open(first, { url: `${origin}/owner-${i}` })).id;
    assert(surface);
    owners.push({ key, surface });
    await first.close();
  }
  await rig.human2.getByRole('button', { name: 'Take control', exact: true }).first().waitFor();

  const control = join(rig.bridgeState, 'fixture-control');
  registry = new ControlRegistry(control, true);
  journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const receiptHead = journal.prepare('SELECT coalesce(max(rowid), 0) AS id FROM operations');
  const since = journal.prepare('SELECT op, state FROM operations WHERE rowid > ? ORDER BY rowid');
  const running = journal.prepare(
    "SELECT count(*) AS count FROM operations WHERE state = 'RUNNING'",
  );
  const config = join(rig.bridgeState, 'fixture-runtime.json');
  await writeFile(config, JSON.stringify({ browser: { companions: true }, control }), {
    mode: 0o600,
  });
  const runtime = await connect('runtime-mcp.js', [config]);
  const [{ id: runtimeId }] = registry.list();
  const execute = (intent, args, target) =>
    runtime.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'browser', intent, arguments: args, target },
    });
  ok(await execute('open', { url: origin + '/parent' }));

  const residents = [];
  for (let i = 0; i < ordinaryLimit - 1; i++) {
    const peer = await resident();
    assert.equal((await peer.call('status')).result?.surface, null);
    residents.push(peer);
  }
  const returning = [];
  for (const owner of owners.slice(0, 2)) {
    const client = await connect('mcp.js', [], owner.key);
    const status = ok(await open(client, { action: 'status' }));
    assert.equal(status.surface?.id, owner.surface);
    assert.equal(status.recoveryRequired, true);
    returning.push(client);
  }
  const releasedResident = residents.pop();
  releasedResident.socket.end();
  await releasedResident.closed;
  const probe = await resident();
  assert.equal((await probe.call('status')).result?.surface, null);
  probe.socket.end();
  await probe.closed;

  await rig.worker.evaluate(
    (surfaceIds) => {
      const lane = globalThis.benchLane;
      const run = lane.run.bind(lane);
      globalThis.pendingPressureReleases = [];
      globalThis.pressureHold = true;
      lane.run = async (message) => {
        const result = await run(message);
        if (
          globalThis.pressureHold &&
          message.op === 'status' &&
          (!result.surface || surfaceIds.includes(result.surface.id))
        ) {
          await new Promise((release) => globalThis.pendingPressureReleases.push(release));
        }
        return result;
      };
    },
    owners.slice(0, 2).map(({ surface }) => surface),
  );
  const heldReplies = [
    ...residents.map((peer) => peer.call('status')),
    ...returning.map((client) => open(client, { action: 'status' })),
  ];
  const held = Promise.all(heldReplies);
  held.catch(() => {});
  await rig.worker.evaluate(async (count) => {
    const deadline = performance.now() + 4000;
    while (globalThis.pendingPressureReleases.length < count && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 5));
    if (globalThis.pendingPressureReleases.length !== count)
      throw Error('Active request pool did not fill');
  }, ordinaryLimit);
  assert.equal(running.get().count, ordinaryLimit);

  const blank = await resident();
  assert.equal((await blank.call('__hello')).result?.protocol, 2);
  const refusedStatus = await blank.call('status');
  assert.equal(refusedStatus.details?.code, 'BROWSER_BROKER_CAPACITY');
  assert.match(refusedStatus.error, /in-flight request limit/);
  blank.socket.end();
  await blank.closed;

  const beforeRefusal = receiptHead.get().id;
  const launch = (path) =>
    runtime.callTool({ name: 'runtime_browser_open_companion', arguments: { url: origin + path } });
  const refused = await launch('/refused-child');
  assert(refused.isError);
  assert.match(refused.content[0].text, /in-flight request limit/);
  assert.equal(refused.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  assert.equal(refused.structuredContent?.retrySafe, true);
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  assert.equal(
    registry.history(runtimeId).find(({ intent }) => intent === 'companion')?.outcome,
    'resource refusal',
  );
  assert.deepEqual(since.all(beforeRefusal), []);

  const third = await connect('mcp.js', [], owners[2].key);
  const recovered = ok(await open(third, { action: 'status' }));
  assert.equal(recovered.surface?.id, owners[2].surface);
  assert.equal(recovered.recoveryRequired, true);
  assert.equal(running.get().count, ordinaryLimit);
  await third.close();

  await rig.worker.evaluate(() => globalThis.pendingPressureReleases.shift()());
  await Promise.race(heldReplies);
  assert.equal(running.get().count, ordinaryLimit - 1);
  const retried = await launch('/retry-child');
  ok(retried);
  const { id: child } = JSON.parse(retried.content[0].text);
  assert(child);
  const deadline = AbortSignal.timeout(4000);
  while (!visits.has('/retry-child')) await once(fixture, 'visit', { signal: deadline });
  ok(await execute('close', {}, child));
  assert.equal(running.get().count, ordinaryLimit - 1);
  await rig.worker.evaluate(() => {
    globalThis.pressureHold = false;
    for (const release of globalThis.pendingPressureReleases.splice(0)) release();
  });
  const acknowledgements = await held;
  for (const reply of acknowledgements.slice(0, residents.length))
    assert.equal(reply.result?.surface, null);
  assert.deepEqual(
    acknowledgements.slice(residents.length).map((reply) => ok(reply).surface?.id),
    owners.slice(0, 2).map(({ surface }) => surface),
  );
  assert.equal(visits.get('/retry-child'), 1);
  assert.equal(visits.has('/refused-child'), false);
  assert.equal(await rig.human.locator('input').inputValue(), 'keep this synthetic draft');
  assert.equal(await selection(), selectedHumanTab);
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      heldOrdinaryResidents: residents.length,
      heldReturningOwners: returning.length,
      activeBeforeRefusal: ordinaryLimit,
      heldDuringSuccessfulRetry: ordinaryLimit - 1,
      freeOrdinaryConnections: 1,
      companionRefusal: refused.structuredContent.code,
      refusedNavigationVisits: 0,
      retryNavigationVisits: 1,
      exactThirdOwnerStatusAtCapacity: true,
      syntheticDraftAndSelectionPreserved: true,
    }),
  );
} finally {
  await rig?.worker
    .evaluate(() => {
      globalThis.pressureHold = false;
      for (const release of globalThis.pendingPressureReleases?.splice(0) ?? []) release();
    })
    .catch(() => {});
  for (const { socket } of peers) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  journal?.close();
  registry?.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
}
