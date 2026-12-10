import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
const journalLock = process.argv.includes('--journal-lock');
const restartBroker = process.argv.includes('--restart-broker');
assert(!restartBroker || journalLock, 'Broker restart requires the journal-lock scenario.');
const clients = [];
const effects = { a: 0, b: 0, peer: 0 };
const server = createServer((request, response) => {
  const name = request.url.slice(1);
  if (request.method === 'POST' && Object.hasOwn(effects, name)) {
    effects[name]++;
    response.end(String(effects[name]));
    return;
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<button style="width:180px;height:80px">Save</button><input aria-label="Draft"><output>0</output>
<script>document.querySelector('button').onclick = async () => {
  const response = await fetch(location.pathname, { method: 'POST' });
  document.querySelector('output').textContent = await response.text();
};</script>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig, journal, writer;

async function connect(name) {
  const key = join(rig.bridgeState, `owner-${name}.json`);
  await createSessionKey(key);
  const client = new Client({ name: 'mutation-cancellation-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(sourceRoot ?? '.', 'src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  const call = (name, args = {}, signal) =>
    client.callTool({ name: 'lane_' + name, arguments: args }, undefined, { signal });
  return { name, call };
}

function result(reply) {
  assert(!reply.isError, reply.content[0]?.text);
  return reply.structuredContent ?? JSON.parse(reply.content.at(-1).text);
}

async function until(observe) {
  const deadline = performance.now() + 4000;
  for (;;) {
    const value = await observe();
    if (value) return value;
    assert(performance.now() < deadline, 'The fixture did not observe the expected state.');
    await delay(15);
  }
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot,
    skipOpen: true,
    timeout: 12000,
  });
  if (restartBroker) {
    const setup = rig.human2;
    await setup.goto(new URL('setup.html', rig.worker.url()).href);
    await setup.locator('#origins').fill(origin);
    await setup.locator('#consent').check();
    await setup.locator('#prepare').click();
    await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  }
  await rig.human.locator('input').fill('independent human draft');
  const owners = [];
  for (const name of ['a', 'b', 'peer']) {
    const owner = await connect(name);
    const url = `${origin}/${name}`;
    const { id } = result(await owner.call('open', { url }));
    const page = await until(() => rig.context.pages().find((page) => page.url() === url));
    await page.locator('input').fill(`draft for ${name}`);
    owners.push({ ...owner, id, page });
  }
  const [a, b, peer] = owners;
  await rig.worker.evaluate(
    (surfaces) => {
      const lane = globalThis.benchLane;
      const run = lane.run.bind(lane);
      const gate = Promise.withResolvers();
      globalThis.releaseMutationReceipts = gate.resolve;
      globalThis.heldMutationReceipts = [];
      lane.run = async (request) => {
        const reply = await run(request);
        if (
          request.op === 'click' &&
          surfaces.includes(lane.sessions.get(request.session)?.surfaceId)
        ) {
          globalThis.heldMutationReceipts.push(request.id);
          await gate.promise;
        }
        return reply;
      };
    },
    [a.id, b.id],
  );
  const interrupted = await Promise.all(
    [a, b].map(async (owner) => {
      const { frame } = result(await owner.call('screenshot'));
      const controller = new AbortController();
      const settled = assert.rejects(
        owner.call('click', { frame, x: 35, y: 35 }, controller.signal),
      );
      return { controller, settled };
    }),
  );
  const receiptIds = await until(async () => {
    const ids = await rig.worker.evaluate(() => globalThis.heldMutationReceipts);
    return ids.length === 2 && effects.a === 1 && effects.b === 1 ? ids : undefined;
  });
  journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const lookup = journal.prepare('SELECT state FROM operations WHERE id=?');
  assert.deepEqual(
    receiptIds.map((id) => lookup.get(id)?.state),
    ['RUNNING', 'RUNNING'],
  );

  let refusedPeerMutation = null;
  let peerReadDuringOutage = null;
  if (journalLock) {
    const frame = result(await peer.call('screenshot')).frame;
    writer = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
    writer.exec('BEGIN IMMEDIATE');
    const refused = await peer.call('click', { frame, x: 35, y: 35 });
    refusedPeerMutation = refused.structuredContent?.code;
    assert.equal(refusedPeerMutation, 'BROWSER_JOURNAL_UNAVAILABLE');
    assert.equal(refused.structuredContent?.mayHaveExecuted, false);
    assert.equal(effects.peer, 0);
  }

  const cancelledAt = performance.now();
  for (const operation of interrupted) operation.controller.abort();
  await Promise.all(interrupted.map(({ settled }) => settled));
  if (journalLock) {
    await until(() =>
      rig.worker.evaluate(
        (ids) => {
          const lane = globalThis.benchLane;
          return (
            [...lane.sessions.values()].filter(
              (owner) => ids.includes(owner.surfaceId) && owner.suspended,
            ).length === ids.length
          );
        },
        [a.id, b.id],
      ),
    );
    assert.deepEqual(
      receiptIds.map((id) => lookup.get(id)?.state),
      ['RUNNING', 'RUNNING'],
    );
    const read = result(await peer.call('open', { action: 'status' }));
    assert.equal(read.surface.id, peer.id);
    assert.equal(read.coordination.journal, false);
    peerReadDuringOutage = true;
    const readPid = async () => Number(await readFile(rig.nativePidFile, 'utf8'));
    const oldPid = restartBroker ? await readPid() : null;
    if (restartBroker) {
      assert(Number.isSafeInteger(oldPid) && oldPid > 1 && oldPid !== process.pid);
      process.kill(oldPid, 'SIGKILL');
    }
    writer.exec('ROLLBACK');
    writer.close();
    writer = undefined;
    if (restartBroker) {
      await until(
        async () =>
          (await readPid()) !== oldPid &&
          (await rig.worker.evaluate(() => globalThis.benchBridge() === 'connected')),
      );
    } else {
      const restored = result(await peer.call('open', { action: 'status' }));
      assert.equal(restored.coordination.journal, true);
    }
  }
  await until(() => receiptIds.every((id) => lookup.get(id)?.state === 'OUTCOME_UNKNOWN'));
  const bothReceiptsClosedMs = performance.now() - cancelledAt;
  const observed = await Promise.all(
    [a, b].map(async (owner) => {
      const status = result(await owner.call('open', { action: 'status' }));
      assert.equal(status.surface.id, owner.id);
      assert.equal(status.recoveryRequired, true);
      return status;
    }),
  );
  for (const owner of [a, b]) {
    const blocked = await owner.call('screenshot');
    assert.equal(blocked.structuredContent?.code, 'SESSION_RECOVERY_REQUIRED');
  }
  if (restartBroker) {
    const status = result(await peer.call('open', { action: 'status' }));
    assert.equal(status.surface.id, peer.id);
    const resumed = result(await peer.call('open', { action: 'resume' }));
    assert.equal(resumed.id, peer.id);
  }
  const peerFrame = result(await peer.call('screenshot')).frame;
  result(await peer.call('click', { frame: peerFrame, x: 35, y: 35 }));
  await until(() => effects.peer === 1);
  await rig.worker.evaluate(() => globalThis.releaseMutationReceipts());
  for (const owner of [a, b]) {
    const resumed = result(await owner.call('open', { action: 'resume' }));
    assert.equal(resumed.id, owner.id);
    result(await owner.call('screenshot'));
    assert.equal(await owner.page.locator('output').textContent(), '1');
    assert.equal(await owner.page.locator('input').inputValue(), `draft for ${owner.name}`);
  }
  assert.deepEqual(effects, { a: 1, b: 1, peer: 1 });
  const effectsBeforeDeliberateRetry = { ...effects };
  const deliberateFrame = result(await a.call('screenshot')).frame;
  result(await a.call('click', { frame: deliberateFrame, x: 35, y: 35 }));
  await until(() => effects.a === 2);
  assert.deepEqual(effects, { a: 2, b: 1, peer: 1 });
  const terminalReceipts = receiptIds.map((id) => lookup.get(id)?.state);
  assert.deepEqual(terminalReceipts, ['OUTCOME_UNKNOWN', 'OUTCOME_UNKNOWN']);
  assert.equal(await rig.human.locator('input').inputValue(), 'independent human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      effectsBeforeDeliberateRetry,
      verifiedEffects: effects,
      terminalReceipts,
      bothReceiptsClosedMs,
      journalLock,
      restartBroker,
      refusedPeerMutation,
      peerReadDuringOutage,
      exactSurfacesObserved: observed.length,
      peerWorkedWhileRepliesHeld: true,
      humanDraftPreserved: true,
    }),
  );
} finally {
  writer?.close();
  await rig?.worker.evaluate(() => globalThis.releaseMutationReceipts?.()).catch(() => {});
  journal?.close();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
