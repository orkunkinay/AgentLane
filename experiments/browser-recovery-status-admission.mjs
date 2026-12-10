import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const requireReserve = process.argv.includes('--require-status-reserve');
const transient = process.argv.includes('--transient-peer');
const sockets = [];
const clients = [];
const server = createServer((_, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;

async function mcp(tokenFile) {
  const client = new Client({ name: 'recovery-status-admission-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
      env: {
        ...process.env,
        AGENTLANE_STATE_DIR: rig.bridgeState,
        AGENTLANE_SESSION_FILE: tokenFile,
      },
    }),
  );
  return {
    open: (args) => client.callTool({ name: 'lane_open', arguments: args }),
    close: () => client.close(),
  };
}

async function ordinarySocket() {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  socket.on('error', () => {});
  sockets.push(socket);
  await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
  return socket;
}
async function send(socket, message) {
  const response = once(socket, 'data', { signal: AbortSignal.timeout(5000) });
  socket.write(JSON.stringify(message) + '\n');
  return JSON.parse((await response)[0].toString());
}
async function close(socket) {
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) });
  socket.end();
  await closed;
}

async function transientPeer(token, recover) {
  const socket = await ordinarySocket();
  const call = (op, args) => send(socket, { id: randomUUID(), op, args });
  assert.equal((await call('__hello')).result?.protocol, 2);
  const binding = await call('__resume', { token, transient: true, recover });
  assert.equal(binding.result?.recoveryRequired, recover);
  return {
    async open(args) {
      const result =
        args.action === 'status'
          ? await call('status')
          : await call('open', args.action === 'resume' ? { resumeOnly: true } : args);
      return { structuredContent: result.result ?? result.details };
    },
    close: () => close(socket),
  };
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 16000,
  });
  await rig.human.locator('input').fill('synthetic draft');
  const activeKey = join(rig.bridgeState, 'active-owner.json');
  const peerKey = join(rig.bridgeState, 'recovering-owner.json');
  await createSessionKey(activeKey);
  if (!transient) await createSessionKey(peerKey);
  const token = transient ? randomBytes(32).toString('hex') : undefined;
  const connectPeer = (recover) => (transient ? transientPeer(token, recover) : mcp(peerKey));
  const orig = await mcp(activeKey);
  const peer = await connectPeer(false);
  const activeSurface = (await orig.open({ url: origin + '/agent' })).structuredContent?.id;
  const peerSurface = (await peer.open({ url: origin + '/peer' })).structuredContent?.id;
  assert(activeSurface && peerSurface);
  await orig.close();
  await peer.close();

  const peers = [];
  for (let index = 0; index < 64; index++) {
    const socket = await ordinarySocket();
    const status = await send(socket, { id: 'establish', op: 'status' });
    assert.equal(status.result?.surface, null);
    peers.push(socket);
  }

  // This owner arrived via overflow but can submit an ordinary command after resuming.
  const overflow = await mcp(activeKey);
  assert.equal((await overflow.open({ action: 'resume' })).structuredContent?.id, activeSurface);
  await rig.worker.evaluate((activeSurface) => {
    const lane = globalThis.benchLane;
    const run = lane.run.bind(lane);
    const { promise, resolve } = Promise.withResolvers();
    globalThis.releaseStatusCommands = resolve;
    globalThis.heldStatusCommands = 0;
    lane.run = async (request) => {
      const response = await run(request);
      if (request.op === 'status' && (!response.surface || response.surface.id === activeSurface)) {
        globalThis.heldStatusCommands++;
        await promise;
      }
      return response;
    };
  }, activeSurface);

  const pending = [
    overflow.open({ action: 'status' }),
    ...peers.slice(1).map((socket) => send(socket, { id: 'held', op: 'status' })),
  ];
  const pendingCompletion = Promise.allSettled(pending);
  await rig.worker.evaluate(async () => {
    const deadline = performance.now() + 4000;
    while (globalThis.heldStatusCommands !== 64) {
      if (performance.now() >= deadline) throw Error('Ordinary command cap was not filled');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });
  await close(peers[0]);

  const recovering = await connectPeer(true);
  const started = performance.now();
  const recoveredStatus = await recovering.open({ action: 'status' });
  const statusMs = performance.now() - started;
  const recoveryStatusAccepted = recoveredStatus.structuredContent?.surface?.id === peerSurface;
  if (requireReserve)
    assert(recoveryStatusAccepted, JSON.stringify(recoveredStatus.structuredContent));
  else if (!recoveryStatusAccepted)
    assert.equal(recoveredStatus.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  const prematureResume = await recovering.open({ action: 'resume' });
  assert.equal(prematureResume.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  assert(peers.slice(1).every((socket) => !socket.destroyed));
  await recovering.close();

  // Claiming a transient resume on an ordinary connection cannot grant reserved status.
  const unverified = await ordinarySocket();
  assert.equal((await send(unverified, { id: 'hello', op: '__hello' })).result?.protocol, 2);
  const bound = await send(unverified, {
    id: 'resume',
    op: '__resume',
    args: { token: randomBytes(32).toString('hex'), transient: true, recover: true },
  });
  assert.equal(bound.result?.recoveryRequired, true);
  const unverifiedStatus = await send(unverified, { id: 'status', op: 'status' });
  assert.equal(unverifiedStatus.details?.code, 'BROWSER_BROKER_CAPACITY');
  await close(unverified);

  await rig.worker.evaluate(() => globalThis.releaseStatusCommands());
  const drained = await pendingCompletion;
  assert(drained.every(({ status }) => status === 'fulfilled'));
  assert.equal(drained[0].value.structuredContent?.surface?.id, activeSurface);
  assert(drained.slice(1).every(({ value }) => value.result?.surface === null));
  const after = await connectPeer(true);
  assert.equal(
    (await after.open({ action: 'status' })).structuredContent?.surface?.id,
    peerSurface,
  );
  assert.equal((await after.open({ action: 'resume' })).structuredContent?.id, peerSurface);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      transientPeer: transient,
      ordinaryCommandsHeld: 64,
      idleOrdinarySlotReleased: true,
      recoveryStatusAccepted,
      statusCode: recoveredStatus.structuredContent?.code ?? null,
      statusMs,
      resumeWaitedForOrdinaryCommandCapacity: true,
      unverifiedStatusRefused: true,
      retainedExactSurfaceAfterDrain: true,
      originalCommandsAcknowledged: drained.length,
      noEviction: true,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await rig?.worker.evaluate(() => globalThis.releaseStatusCommands?.()).catch(() => {});
  for (const socket of sockets) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
