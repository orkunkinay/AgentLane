import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const peers = [];
const clients = [];
const transient = process.argv.includes('--transient');
const stressReserve = process.argv.includes('--reserve-limit');
assert(!transient || !stressReserve);
let rig, held;
const fixture = createServer((request, response) => {
  if (request.url === '/held') {
    held = response;
    fixture.emit('held');
    return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end('<input aria-label="Note">');
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;
async function connect(tokenFile) {
  const client = new Client({ name: 'browser-reconnect-pressure', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: {
        AGENTLANE_STATE_DIR: rig.bridgeState,
        ...(tokenFile ? { AGENTLANE_SESSION_FILE: tokenFile } : {}),
      },
    }),
  );
  return {
    client,
    open: (arguments_) => client.callTool({ name: 'lane_open', arguments: arguments_ }),
  };
}
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 12000, skipOpen: true });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human.locator('input').fill('synthetic human draft');

  const ownerToken = join(rig.bridgeState, 'returning-owner.json');
  const newToken = join(rig.bridgeState, 'new-client.json');
  if (!transient) await createSessionKey(ownerToken);
  await createSessionKey(newToken);
  const old = await connect(transient ? undefined : ownerToken);
  const opened = await old.open({ url: origin + '/agent' });
  assert(!opened.isError, opened.content[0].text);
  const surface = opened.structuredContent.id;
  const page = await rig.ready();
  await page.locator('input').fill('recoverable draft');
  if (transient) {
    const controller = new AbortController();
    const dispatched = once(fixture, 'held', { signal: AbortSignal.timeout(10000) });
    const interrupted = assert.rejects(
      old.client.callTool(
        {
          name: 'lane_navigate',
          arguments: { url: origin + '/held' },
        },
        undefined,
        { signal: controller.signal },
      ),
    );
    await dispatched;
    controller.abort();
    await interrupted;
  } else await old.client.close();
  const otherOwners = [];
  if (stressReserve) {
    for (let index = 0; index < 2; index++) {
      const token = join(rig.bridgeState, 'additional-owner-' + index + '.json');
      await createSessionKey(token);
      const peer = await connect(token);
      const opened = await peer.open({ url: origin + '/peer-' + index });
      assert(!opened.isError, opened.content[0].text);
      otherOwners.push({ token, surface: opened.structuredContent.id });
      await peer.client.close();
    }
  }
  await rig.human2.getByRole('button', { name: 'Take control', exact: true }).first().waitFor();

  for (let i = 0; i < 64; i++) {
    const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
    socket.on('error', () => {});
    const closed = once(socket, 'close');
    peers.push({ socket, closed });
    await once(socket, 'connect');
    const response = once(socket, 'data');
    socket.write(JSON.stringify({ id: 'status', op: 'status' }) + '\n');
    assert.equal(JSON.parse((await response)[0].toString()).result?.surface, null);
  }

  const fresh = await connect(newToken);
  const freshStatus = await fresh.open({ action: 'status' });
  assert.equal(freshStatus.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  // A self-declared transient recovery flag is insufficient.
  const impostor = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  impostor.on('error', () => {});
  peers.push({ socket: impostor, closed: once(impostor, 'close') });
  await once(impostor, 'connect');
  const hello = once(impostor, 'data');
  impostor.write(JSON.stringify({ id: 'hello', op: '__hello' }) + '\n');
  const greeting = JSON.parse((await hello)[0].toString());
  if (greeting.result) {
    const denial = once(impostor, 'data');
    impostor.write(
      JSON.stringify({
        id: 'resume',
        op: '__resume',
        args: { token: randomBytes(32).toString('hex'), transient: true, recover: true },
      }) + '\n',
    );
    assert.equal(JSON.parse((await denial)[0].toString()).details?.code, 'BROWSER_BROKER_CAPACITY');
  } else assert.equal(greeting.event, 'capacity');
  impostor.destroy();

  let undecidedExpiryMs = null;
  if (stressReserve) {
    const began = performance.now();
    const stalled = [];
    for (let i = 0; i < 16; i++) {
      const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
      socket.on('error', () => {});
      const closed = once(socket, 'close');
      peers.push({ socket, closed });
      stalled.push(closed);
      await once(socket, 'connect');
    }
    const deadline = new AbortController();
    try {
      await Promise.race([
        Promise.all(stalled),
        delay(2000, undefined, { signal: deadline.signal }).then(() =>
          assert.fail('Recovery intake did not expire'),
        ),
      ]);
    } finally {
      deadline.abort();
    }
    undecidedExpiryMs = performance.now() - began;
  }
  const returning = transient ? old : await connect(ownerToken);
  const start = performance.now();
  const saturated = await returning.open({ action: 'status' });
  const saturatedMs = performance.now() - start;
  let recovery = saturated;
  let secondRefusal = null;
  if (saturated.isError) {
    await delay(250);
    const retry = await returning.open({ action: 'status' });
    secondRefusal = retry.structuredContent?.code ?? null;
    peers[0].socket.end();
    await peers[0].closed;
    recovery = await returning.open({ action: 'status' });
  }
  assert(!recovery.isError, recovery.content[0].text);
  let reserveBoundVerified = false;
  if (stressReserve) {
    assert(!saturated.isError);
    const second = await connect(otherOwners[0].token);
    const secondStatus = await second.open({ action: 'status' });
    assert.equal(secondStatus.structuredContent?.surface?.id, otherOwners[0].surface);
    const third = await connect(otherOwners[1].token);
    assert.equal(
      (await third.open({ action: 'status' })).structuredContent?.code,
      'BROWSER_BROKER_CAPACITY',
    );
    assert(peers.slice(0, 64).every(({ socket }) => !socket.destroyed));
    await second.client.close();
    const thirdStatus = await third.open({ action: 'status' });
    assert.equal(thirdStatus.structuredContent?.surface?.id, otherOwners[1].surface);
    reserveBoundVerified = true;
  }
  assert.equal(recovery.structuredContent.surface.id, surface);
  if (transient) assert(held && !held.destroyed && !held.writableEnded);
  else assert.equal(await page.locator('input').inputValue(), 'recoverable draft');
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      occupiedSlots: 64,
      transient,
      reserveBoundVerified,
      undecidedExpiryMs,
      falseRecoveryClaimRefused: true,
      newClientCode: freshStatus.structuredContent.code,
      returningAcceptedAtCapacity: !saturated.isError,
      returningCode: saturated.structuredContent?.code ?? null,
      saturatedMs,
      secondRefusal,
      recoveryMs: performance.now() - start,
      sameSurface: true,
      neighbourUnaffected: true,
    }),
  );
} finally {
  held?.destroy();
  for (const { socket } of peers) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
