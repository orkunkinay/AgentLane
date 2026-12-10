import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey, readSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const required = process.argv.includes('--require-cancel-safe');
const afterAdmission = process.argv.includes('--after-admission');
const clients = [];
const sockets = [];
const server = createServer((_, reply) => {
  reply.setHeader('Content-Type', 'text/html; charset=utf-8');
  reply.end('<input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
let journal;

async function clientFor(key) {
  const client = new Client({ name: 'recovery-cancellation-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  return {
    open: (arguments_, signal) =>
      client.callTool({ name: 'lane_open', arguments: arguments_ }, undefined, { signal }),
    close: () => client.close(),
  };
}

async function rawClient() {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  sockets.push(socket);
  const closed = once(socket, 'close');
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  await once(socket, 'connect', { signal: AbortSignal.timeout(2000) });
  return {
    socket,
    async call(op, args = {}) {
      const id = randomUUID();
      const response = once(lines, 'line', { signal: AbortSignal.timeout(3000) });
      socket.write(JSON.stringify({ id, op, ...args }) + '\n');
      const result = JSON.parse((await response)[0]);
      assert.equal(result.id, id);
      return result;
    },
    async close() {
      socket.end();
      await closed;
    },
  };
}

async function returning(owner) {
  const transport = await rawClient();
  const hello = await transport.call('__hello', { waitForRecovery: true });
  assert.equal(hello.result?.protocol, 2);
  const start = performance.now();
  const admission = transport.call('__resume', { args: { token: owner.token } }).then((reply) => ({
    reply,
    waitMs: performance.now() - start,
  }));
  return { ...transport, admission };
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 16000,
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const owners = [];
  for (let index = 0; index < 4; index++) {
    const key = join(rig.bridgeState, 'queued-owner-' + index + '.json');
    await createSessionKey(key);
    const client = await clientFor(key);
    const opened = await client.open({ url: origin + '/agent-' + index });
    assert(!opened.isError, JSON.stringify(opened.structuredContent));
    owners.push({ key, token: await readSessionKey(key), surface: opened.structuredContent.id });
    await client.close();
  }
  const residents = [];
  for (let index = 0; index < 64; index++) {
    const client = await rawClient();
    assert.equal((await client.call('status')).result?.surface, null);
    residents.push(client);
  }
  const first = await returning(owners[0]);
  const second = await returning(owners[1]);
  for (const [index, connection] of [first, second].entries()) {
    assert.equal((await connection.admission).reply.result?.recoveryRequired, true);
    assert.equal((await connection.call('status')).result?.surface?.id, owners[index].surface);
  }

  const cancelledClient = await clientFor(owners[2].key);
  if (afterAdmission)
    await rig.worker.evaluate((surfaceId) => {
      const lane = globalThis.benchLane;
      const run = lane.run.bind(lane);
      const gate = Promise.withResolvers();
      globalThis.releaseCancellingStatus = gate.resolve;
      lane.run = async (message) => {
        const result = await run(message);
        if (message.op === 'status' && result.surface?.id === surfaceId) {
          globalThis.cancellingStatusHeld = message.id;
          lane.run = run;
          await gate.promise;
        }
        return result;
      };
    }, owners[2].surface);
  const controller = new AbortController();
  const cancelled = assert.rejects(cancelledClient.open({ action: 'status' }, controller.signal));
  await delay(45);
  const duplicate = await returning(owners[2]);
  assert.equal((await duplicate.admission).reply.details?.code, 'SESSION_IN_USE');
  const next = await returning(owners[3]);
  assert.equal(
    await Promise.race([next.admission.then(() => 'replied'), delay(25, 'queued')]),
    'queued',
  );

  let heldReceipt;
  let receiptState;
  if (afterAdmission) {
    await residents[0].close();
    heldReceipt = await rig.worker.evaluate(async () => {
      const deadline = performance.now() + 1000;
      while (!globalThis.cancellingStatusHeld && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 5));
      if (!globalThis.cancellingStatusHeld)
        throw Error('The cancelled owner did not reach status.');
      return globalThis.cancellingStatusHeld;
    });
    journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
    receiptState = journal.prepare('SELECT state FROM operations WHERE id=?');
    assert.equal(receiptState.get(heldReceipt)?.state, 'RUNNING');
  }
  const cancellationStarted = performance.now();
  controller.abort();
  await cancelled;
  if (!afterAdmission) await residents[0].close();
  const admitted = await next.admission;
  const nextAcknowledgedAfterCancelMs = performance.now() - cancellationStarted;
  const nextOwnerAdmitted = Boolean(admitted.reply.result);
  let exactSurface = false;
  if (nextOwnerAdmitted)
    exactSurface = (await next.call('status')).result?.surface?.id === owners[3].surface;
  if (afterAdmission) {
    assert.equal(receiptState.get(heldReceipt)?.state, 'FAILED');
    await rig.worker.evaluate(() => globalThis.releaseCancellingStatus());
    assert.equal((await next.call('status')).result?.surface?.id, owners[3].surface);
    assert.equal(receiptState.get(heldReceipt)?.state, 'FAILED');
  }

  const retry = await returning(owners[2]);
  const retryResult = await retry.admission;
  const cancelledOwnerLeftLease = retryResult.reply.details?.code === 'SESSION_IN_USE';
  const secondRetry = await returning(owners[2]);
  const secondRetryResult = await secondRetry.admission;
  if (required) {
    assert(nextOwnerAdmitted && exactSurface, JSON.stringify(admitted.reply.details));
    assert.equal(cancelledOwnerLeftLease, false);
    assert.equal(retryResult.reply.details?.code, 'BROWSER_BROKER_CAPACITY');
    assert.equal(secondRetryResult.reply.details?.code, 'BROWSER_BROKER_CAPACITY');
  }
  assert(residents.slice(1).every(({ socket }) => !socket.destroyed));
  assert.equal((await first.call('status')).result?.surface?.id, owners[0].surface);
  assert.equal((await second.call('status')).result?.surface?.id, owners[1].surface);
  await second.close();
  const explicitRetry = await cancelledClient.open({ action: 'status' });
  assert.equal(explicitRetry.structuredContent?.surface?.id, owners[2].surface);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      ordinaryConnectionsAtStart: 64,
      recoveryConnectionsAtStart: 2,
      cancellationPhase: afterAdmission ? 'awaiting-status-reply' : 'awaiting-admission',
      cancelledOwnerLeftLease,
      nextOwnerAdmitted,
      nextOwnerCode: admitted.reply.details?.code ?? null,
      nextOwnerWaitMs: admitted.waitMs,
      nextAcknowledgedAfterCancelMs,
      interruptedStatusReceiptAfterLateReply: heldReceipt
        ? receiptState.get(heldReceipt)?.state
        : null,
      nextOwnerInspectedExactSurface: exactSurface,
      retryCode: retryResult.reply.details?.code ?? null,
      retryWaitMs: retryResult.waitMs,
      secondRetryCode: secondRetryResult.reply.details?.code ?? null,
      secondRetryWaitMs: secondRetryResult.waitMs,
      explicitRetryRecoveredExactSurface: true,
      residentsPreserved: true,
      humanDraftPreserved: true,
    }),
  );
} finally {
  journal?.close();
  if (afterAdmission)
    await rig?.worker.evaluate(() => globalThis.releaseCancellingStatus?.()).catch(() => {});
  for (const socket of sockets) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
