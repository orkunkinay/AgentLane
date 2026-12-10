import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey, readSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const peers = [];
const clients = [];
const transient = process.argv.includes('--transient');
const stressReserve = process.argv.includes('--reserve-limit');
const commands = process.argv.includes('--commands');
const baseline = process.argv.includes('--baseline');
const ordinaryChurn = process.argv.includes('--ordinary-churn');
const churnBaseline = process.argv.includes('--churn-baseline');
const handshakeDeparture = process.argv.includes('--handshake-departure');
const handshakeBaseline = process.argv.includes('--handshake-baseline');
const waitOrder = process.argv.includes('--wait-order');
const requireWaitOrder = process.argv.includes('--require-wait-order');
const journalLock = process.argv.includes('--journal-lock');
const journalRollover = process.argv.includes('--journal-rollover');
const requireJournalRollover = process.argv.includes('--require-journal-rollover');
const missingWitness = process.argv.includes('--missing-witness');
const requireWitnessRelease = process.argv.includes('--require-witness-release');
const witnessJournalLock = process.argv.includes('--witness-journal-lock');
const idleReservations = process.argv.includes('--idle-reservations');
const requireIdleExpiry = process.argv.includes('--require-idle-expiry');
const resumedChurn = process.argv.includes('--resumed-churn');
const releaseInProcess = process.argv.includes('--release-in-process');
const transientRelease = process.argv.includes('--transient-release');
assert(!journalLock || (commands && waitOrder));
assert(!journalRollover || (!transient && !commands && !stressReserve));
assert(!requireJournalRollover || journalRollover);
assert(!missingWitness || (!transient && !commands && !stressReserve && !journalRollover));
assert(!requireWitnessRelease || missingWitness);
assert(!witnessJournalLock || missingWitness);
assert(
  !idleReservations ||
    (!transient && !commands && !stressReserve && !journalRollover && !missingWitness),
);
assert(!requireIdleExpiry || idleReservations);
assert(!resumedChurn || (ordinaryChurn && !churnBaseline));
assert(!releaseInProcess || resumedChurn);
assert(!transientRelease || transient);
assert(!requireWaitOrder || waitOrder);
assert(!waitOrder || (commands && stressReserve && !baseline));
assert(!handshakeDeparture || (stressReserve && !ordinaryChurn && !commands));
assert(!handshakeBaseline || handshakeDeparture);
assert(!ordinaryChurn || (stressReserve && !commands));
assert(!churnBaseline || ordinaryChurn);
assert(!transient || !stressReserve);
assert(!baseline || (commands && !stressReserve && !transient));
let rig, held, writer;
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
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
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
async function queueOwner(owner) {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  socket.on('error', () => {});
  const closed = once(socket, 'close');
  peers.push({ socket, closed });
  await once(socket, 'connect');
  const token = await readSessionKey(owner.token);
  const response = once(socket, 'data', { signal: AbortSignal.timeout(2000) });
  socket.write(JSON.stringify({ id: 'hello', op: '__hello', waitForRecovery: true }) + '\n');
  const hello = JSON.parse((await response)[0].toString());
  if (hello.event === 'capacity') {
    await closed;
    return { response: Promise.resolve({ result: null, code: 'BROWSER_BROKER_CAPACITY' }) };
  }
  assert.equal(hello.result?.protocol, 2);
  const admitted = Promise.race([
    once(socket, 'data', { signal: AbortSignal.timeout(2000) }).then(([row]) =>
      JSON.parse(row.toString()),
    ),
    closed.then(() => ({ code: 'closed' })),
  ]);
  socket.write(JSON.stringify({ id: 'resume', op: '__resume', args: { token } }) + '\n');
  return { response: admitted, socket, closed };
}

function rawCall({ socket }, op) {
  const result = once(socket, 'data', { signal: AbortSignal.timeout(3000) });
  socket.write(JSON.stringify({ id: op, op }) + '\n');
  return result.then(([row]) => JSON.parse(row.toString()));
}
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    timeout: 12000,
    skipOpen: true,
  });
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
  if (transientRelease) {
    const released = await old.open({ action: 'release' });
    assert.equal(released.structuredContent?.released, true);
    const observed = await old.open({ action: 'status' });
    assert.equal(observed.structuredContent?.recoveryRequired, true);
    assert.equal(observed.structuredContent?.surface?.id, surface);
    const resumed = await old.open({ action: 'resume' });
    assert.equal(resumed.structuredContent?.id, surface);
    assert.equal(await page.locator('input').inputValue(), 'recoverable draft');
  }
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
  const lostKeys = [];
  if (missingWitness) {
    for (let i = 0; i < 2; i++) {
      const key = join(rig.bridgeState, `missing-owner-${i}.json`);
      const url = `${origin}/missing-${i}`;
      await createSessionKey(key);
      const owner = await connect(key);
      const navigation = rig.context.waitForEvent('response', {
        predicate: (r) => r.url() === url && r.request().isNavigationRequest(),
        timeout: 3000,
      });
      const reply = await owner.open({ url });
      assert(!reply.isError, reply.content[0].text);
      const tab = (await navigation).frame().page();
      await tab.close();
      await owner.client.close();
      lostKeys.push(key);
    }
  }
  const otherOwners = [];
  if (stressReserve || idleReservations) {
    for (let index = 0; index < (waitOrder || idleReservations ? 3 : 2); index++) {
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

  const journalPath = join(rig.bridgeState, 'operations.sqlite');
  if (journalRollover) {
    const fixtureJournal = new DatabaseSync(journalPath);
    try {
      const aged = fixtureJournal
        .prepare("UPDATE operations SET created=0 WHERE op='open' AND state='COMPLETED'")
        .run();
      assert.equal(aged.changes, 1);
      fixtureJournal.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4095)
        INSERT INTO operations SELECT 'fixture-row-'||i, 'fixture-dedupe-'||i, 'fixture-neighbor', 'status', 'COMPLETED', i FROM indices`);
    } finally {
      fixtureJournal.close();
    }
  }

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

  if (commands) {
    if (journalLock) {
      writer = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'));
      writer.exec('BEGIN IMMEDIATE');
    }
    await rig.worker.evaluate((returningSurfaceToHold) => {
      const lane = globalThis.benchLane;
      const run = lane.run.bind(lane);
      const hold = new Promise((resolve) => {
        globalThis.releaseCapacityCommands = resolve;
      });
      globalThis.heldCapacityCommands = 0;
      globalThis.capacityHeldSurfaces = new Set([returningSurfaceToHold].filter(Boolean));
      globalThis.heldRecoveryStatuses = new Set();
      lane.run = async (message) => {
        const result = await run(message);
        if (message.op === 'status' && !result.surface) {
          globalThis.heldCapacityCommands++;
          await hold;
        } else if (
          message.op === 'status' &&
          globalThis.capacityHeldSurfaces.has(result.surface?.id)
        ) {
          globalThis.heldRecoveryStatuses.add(result.surface.id);
          await hold;
        }
        return result;
      };
    }, otherOwners[0]?.surface ?? null);
    for (const { socket } of peers)
      socket.write(JSON.stringify({ id: 'held-status', op: 'status' }) + '\n');
    await rig.worker.evaluate(async () => {
      const deadline = performance.now() + 3000;
      while (globalThis.heldCapacityCommands < 64 && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 5));
      if (globalThis.heldCapacityCommands !== 64) throw Error('Broker command cap was not filled.');
    });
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

  let idleReservationResult;
  if (idleReservations) {
    const idleOwnerSurfaces = otherOwners.slice(0, 2).map((owner) => owner.surface);
    const epochs = () =>
      rig.worker.evaluate((surfaces) => {
        const owners = [...globalThis.benchLane.sessions.values()];
        return surfaces.map(
          (surface) => owners.find(({ surfaceId }) => surfaceId === surface)?.controlEpoch,
        );
      }, idleOwnerSurfaces);
    const beforeEpochs = await epochs();
    assert(beforeEpochs.every(Number.isInteger));
    const holders = [];
    for (const owner of otherOwners.slice(0, 2)) {
      const holder = await queueOwner(owner);
      assert.equal((await holder.response).result?.recoveryRequired, true);
      holders.push(holder);
    }
    assert.equal((await rawCall(holders[0], 'click')).details?.code, 'SESSION_RECOVERY_REQUIRED');
    const order = [];
    const queuedOwners = [{ token: ownerToken, surface }, otherOwners[2]];
    const startWait = performance.now();
    const queued = [];
    for (const [index, owner] of queuedOwners.entries()) {
      const waiter = await queueOwner(owner);
      const admitted = waiter.response.then((reply) => {
        if (reply.result) order.push(index);
        return reply;
      });
      queued.push({ waiter, admitted });
    }
    assert.deepEqual(
      await Promise.race([
        Promise.all(queued.map(({ admitted }) => admitted)),
        delay(25, 'waiting'),
      ]),
      'waiting',
    );
    const decisions = await Promise.all(queued.map(({ admitted }) => admitted));
    const waiterElapsedMs = performance.now() - startWait;
    const automatic = decisions.every((reply) => reply.result?.recoveryRequired);
    const retired = [];
    for (const holder of holders) {
      const verdict = await Promise.race([holder.closed.then(() => 'expired'), delay(25, 'held')]);
      retired.push(verdict);
      if (verdict === 'held') {
        holder.socket.end();
        await holder.closed;
      }
    }
    if (requireIdleExpiry) {
      assert(automatic);
      assert.deepEqual(retired, ['expired', 'expired']);
      assert.deepEqual(order, [0, 1]);
      assert.deepEqual(await epochs(), beforeEpochs);
    } else {
      assert(decisions.every((reply) => reply.details?.code === 'BROWSER_BROKER_CAPACITY'));
      assert.deepEqual(retired, ['held', 'held']);
    }
    for (const [index, { waiter }] of queued.entries()) {
      if (!decisions[index].result) continue;
      assert.equal(
        (await rawCall(waiter, 'status')).result?.surface?.id,
        queuedOwners[index].surface,
      );
      waiter.socket.end();
      await waiter.closed;
    }
    const retry = await connect(otherOwners[0].token);
    const resumed = await retry.open({ action: 'resume' });
    assert(!resumed.isError, resumed.content[0]?.text);
    assert.equal(resumed.structuredContent?.id, otherOwners[0].surface);
    await retry.client.close();
    assert(peers.slice(0, 64).every(({ socket }) => !socket.destroyed));
    idleReservationResult = {
      automatic,
      retired,
      order,
      waiterElapsedMs,
      idleExpiryPreservedControl: requireIdleExpiry,
      savedTabResumedExactly: true,
    };
  }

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
  const lostClients = [];
  const lostResults = [];
  if (missingWitness) {
    if (witnessJournalLock) {
      writer = new DatabaseSync(journalPath);
      writer.exec('BEGIN IMMEDIATE');
    }
    for (const key of lostKeys) {
      const lost = await connect(key);
      const observed = await lost.open({ action: 'status' });
      assert(!observed.isError, observed.content[0].text);
      assert.equal(observed.structuredContent?.surface, null);
      assert.equal(observed.structuredContent?.recoveryRequired, true);
      assert.equal(observed.structuredContent?.coordination?.journal, !witnessJournalLock);
      assert(!Object.hasOwn(observed.structuredContent, 'recoveryWitnessAbsent'));
      lostClients.push(lost);
      lostResults.push({
        journaled: observed.structuredContent.coordination.journal,
        nullSurface: true,
      });
    }
  }
  const start = performance.now();
  const saturated = await returning.open({ action: 'status' });
  const saturatedMs = performance.now() - start;
  let rolloverWitness;
  if (journalRollover) {
    const journal = new DatabaseSync(journalPath, { readOnly: true });
    try {
      const { total, oldOpen } = journal
        .prepare("SELECT count(*) AS total, sum(op='open') AS oldOpen FROM operations")
        .get();
      assert.equal(total, 4096);
      assert.equal(oldOpen, 0);
      rolloverWitness = { retainedReceipts: total, openReceiptPruned: true };
    } finally {
      journal.close();
    }
    if (requireJournalRollover) {
      assert(!saturated.isError, saturated.content[0]?.text);
      assert(peers.slice(0, 64).every(({ socket }) => !socket.destroyed));
    } else if (saturated.isError)
      assert.equal(saturated.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  }
  if (journalLock) assert.equal(saturated.structuredContent?.coordination.journal, false);
  let recovery = saturated;
  let secondRefusal = null;
  if (commands && baseline) {
    assert(saturated.isError);
    // Wait for an actual peer acknowledgement so at least one command receipt is free.
    const drained = once(peers[0].socket, 'data', { signal: AbortSignal.timeout(3000) });
    await rig.worker.evaluate(() => globalThis.releaseCapacityCommands());
    await drained;
    recovery = await returning.open({ action: 'status' });
  } else if (commands) {
    assert(!saturated.isError, saturated.content[0].text);
    assert.equal(
      (await returning.open({ action: 'resume' })).structuredContent?.code,
      'BROWSER_BROKER_CAPACITY',
    );
  } else if (missingWitness && saturated.isError) {
    assert(!requireWitnessRelease, saturated.content[0]?.text);
    assert.equal(saturated.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
    await lostClients[0].client.close();
    recovery = await returning.open({ action: 'status' });
  } else if (saturated.isError) {
    await delay(250);
    const retry = await returning.open({ action: 'status' });
    secondRefusal = retry.structuredContent?.code ?? null;
    peers[0].socket.end();
    await peers[0].closed;
    recovery = await returning.open({ action: 'status' });
  }
  assert(!recovery.isError, recovery.content[0].text);
  let reserveBoundVerified = false;
  let ordinaryChurnResults;
  let handshakeResult;
  let recoveryWaitOrder;
  let resumedChurnResult;
  if (stressReserve) {
    assert(!saturated.isError);
    let negotiating, negotiatorClosed, token;
    if (handshakeDeparture) {
      token = await readSessionKey(otherOwners[1].token);
      negotiating = net.createConnection(join(rig.bridgeState, 'browser.sock'));
      negotiating.on('error', () => {});
      negotiatorClosed = once(negotiating, 'close');
      peers.push({ socket: negotiating, closed: negotiatorClosed });
      await once(negotiating, 'connect');
      const response = once(negotiating, 'data', { signal: AbortSignal.timeout(1000) });
      negotiating.write(JSON.stringify({ id: 'waiting-hello', op: '__hello' }) + '\n');
      assert.equal(JSON.parse((await response)[0].toString()).result?.protocol, 2);
    }
    const second = await connect(otherOwners[0].token);
    const secondStatus = second.open({ action: 'status' }).catch(() => null);
    let firstStatus;
    if (commands) {
      await rig.worker.evaluate((id) => {
        globalThis.capacityHeldSurfaces.add(id);
      }, surface);
      firstStatus = returning.open({ action: 'status' }).catch(() => null);
      await rig.worker.evaluate(async () => {
        const deadline = performance.now() + 3000;
        while (globalThis.heldRecoveryStatuses.size < 2 && performance.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 5));
        if (globalThis.heldRecoveryStatuses.size !== 2)
          throw Error('Both recovery status requests must be in flight.');
      });
    } else {
      assert.equal((await secondStatus)?.structuredContent?.surface?.id, otherOwners[0].surface);
    }
    if (handshakeDeparture) {
      const previous = peers[0];
      previous.socket.end();
      await previous.closed;
      const began = performance.now();
      const response = once(negotiating, 'data', { signal: AbortSignal.timeout(1000) });
      negotiating.write(
        JSON.stringify({ id: 'waiting-resume', op: '__resume', args: { token } }) + '\n',
      );
      const resumed = JSON.parse((await response)[0].toString());
      handshakeResult = {
        accepted: Boolean(resumed.result),
        code: resumed.details?.code ?? null,
        confirmMs: performance.now() - began,
      };
      if (handshakeBaseline) assert.equal(handshakeResult.code, 'BROWSER_BROKER_CAPACITY');
      else {
        assert.equal(resumed.result?.recoveryRequired, true);
        // Promotion into ordinary capacity keeps the established connection after the reserve deadline.
        await delay(550);
        const status = once(negotiating, 'data', { signal: AbortSignal.timeout(1000) });
        negotiating.write(JSON.stringify({ id: 'waiting-status', op: 'status' }) + '\n');
        assert.equal(
          JSON.parse((await status)[0].toString()).result?.surface?.id,
          otherOwners[1].surface,
        );
        // Even this previously verified connection must use an ordinary slot after promotion.
        handshakeResult.promotedConnectionSurvivedIdleWindow = true;
        const newcomer = await connect(newToken);
        assert.equal(
          (await newcomer.open({ action: 'status' })).structuredContent?.code,
          'BROWSER_BROKER_CAPACITY',
        );
      }
      negotiating.end();
      await negotiatorClosed;
    }
    if (handshakeDeparture) {
      const filler = await connect(newToken);
      const occupied = await filler.open({ action: 'status' });
      assert(!occupied.isError, occupied.content[0].text);
    }
    if (waitOrder) {
      // Both operations already reached Chrome. The idle reservation deadline must leave them pending.
      assert.equal(
        await Promise.race([firstStatus, secondStatus, delay(550, 'still pending')]),
        'still pending',
      );
      const beforeVacancy = (attempt) =>
        Promise.race([
          attempt.response.then((reply) => reply.code ?? reply.details?.code ?? 'accepted'),
          delay(25, 'waiting'),
        ]);
      const earlier = await queueOwner(otherOwners[1]);
      const beforeRelease = await beforeVacancy(earlier);
      let recent = await queueOwner(otherOwners[2]);
      const laterBeforeRelease = await beforeVacancy(recent);
      let cancelledWait = null;
      if (laterBeforeRelease === 'waiting') {
        recent.socket.destroy();
        await recent.closed;
        cancelledWait = (await recent.response).code;
        recent = await queueOwner(otherOwners[2]);
        assert.equal(await beforeVacancy(recent), 'waiting');
      }
      const duplicate = await queueOwner(otherOwners[1]);
      const duplicateCode = await beforeVacancy(duplicate);
      const unverified = await queueOwner({ token: newToken });
      const unverifiedCode = await beforeVacancy(unverified);
      assert.equal(unverifiedCode, 'BROWSER_BROKER_CAPACITY');
      const order = [];
      const earlierAdmitted = earlier.response.then((reply) => {
        if (reply.result) order.push('earlier');
        return reply;
      });
      // The existing client leaves voluntarily. Its pending status stays interrupted.
      await second.client.close();
      if (laterBeforeRelease === 'BROWSER_BROKER_CAPACITY')
        recent = await queueOwner(otherOwners[2]);
      const laterAdmitted = recent.response.then((reply) => {
        if (reply.result) order.push('later');
        return reply;
      });
      const earlierReply = await earlierAdmitted;
      if (earlierReply.result) {
        const status = once(earlier.socket, 'data', { signal: AbortSignal.timeout(2000) });
        earlier.socket.write(JSON.stringify({ id: 'status', op: 'status' }) + '\n');
        assert.equal(
          JSON.parse((await status)[0].toString()).result?.surface?.id,
          otherOwners[1].surface,
        );
        earlier.socket.end();
        await earlier.closed;
      }
      const laterReply = await laterAdmitted;
      if (laterReply.result) {
        const status = once(recent.socket, 'data', { signal: AbortSignal.timeout(2000) });
        recent.socket.write(JSON.stringify({ id: 'status', op: 'status' }) + '\n');
        assert.equal(
          JSON.parse((await status)[0].toString()).result?.surface?.id,
          otherOwners[2].surface,
        );
        recent.socket.end();
        await recent.closed;
      }
      assert(peers.slice(0, 64).every(({ socket }) => !socket.destroyed));
      recoveryWaitOrder = {
        admittedStatusesHeldPastIdleWindow: true,
        earlierBeforeRelease: beforeRelease,
        laterBeforeRelease,
        duplicateCode,
        unverifiedCode,
        cancelledWait,
        earlierAccepted: Boolean(earlierReply.result),
        laterAccepted: Boolean(laterReply.result),
        order,
      };
      if (requireWaitOrder) {
        assert.equal(beforeRelease, 'waiting');
        assert.equal(laterBeforeRelease, 'waiting');
        assert.equal(duplicateCode, 'SESSION_IN_USE');
        assert.equal(cancelledWait, 'closed');
        assert(earlierReply.result && laterReply.result);
        assert.deepEqual(order, ['earlier', 'later']);
      }
      await rig.worker.evaluate(() => globalThis.releaseCapacityCommands());
      assert.equal((await firstStatus)?.structuredContent?.surface?.id, surface);
      assert((await secondStatus)?.isError ?? true);
      reserveBoundVerified = true;
    } else {
      const third = await connect(otherOwners[1].token);
      assert.equal(
        (await third.open({ action: 'status' })).structuredContent?.code,
        'BROWSER_BROKER_CAPACITY',
      );
      assert(peers.slice(handshakeDeparture ? 1 : 0, 64).every(({ socket }) => !socket.destroyed));
      if (ordinaryChurn) {
        if (resumedChurn) {
          const resumed = await Promise.all([
            returning.open({ action: 'resume' }),
            second.open({ action: 'resume' }),
          ]);
          assert.deepEqual(
            resumed.map((reply) => reply.structuredContent?.id),
            [surface, otherOwners[0].surface],
          );
          for (const reply of resumed)
            assert.equal(reply.structuredContent?.control, 'AGENT_CONTROL');
          const before = await rig.context
            .pages()
            .find((candidate) => candidate.url() === origin + '/peer-0');
          assert(before);
          await before.locator('input').fill('draft from resumed reserved owner');
          resumedChurnResult = {
            bothResumed: true,
            ordinaryReplacements: 0,
            blockedReturningReads: 0,
          };
        }
        ordinaryChurnResults = [];
        for (let iteration = 0; iteration < 3; iteration++) {
          const previous = peers[iteration];
          previous.socket.end();
          await previous.closed;
          const replacementToken = join(rig.bridgeState, 'ordinary-churn-' + iteration + '.json');
          await createSessionKey(replacementToken);
          const replacement = await connect(replacementToken);
          const begin = performance.now();
          const response = await replacement.open({ action: 'status' });
          ordinaryChurnResults.push({
            accepted: !response.isError,
            code: response.structuredContent?.code ?? null,
            ms: performance.now() - begin,
          });
          if (churnBaseline) break;
          assert(!response.isError, response.content[0].text);
          assert.equal(response.structuredContent.surface, null);
          const atCapacity = await third.open({ action: 'status' });
          assert.equal(atCapacity.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
          if (resumedChurn) {
            resumedChurnResult.ordinaryReplacements++;
            resumedChurnResult.blockedReturningReads++;
          }
        }
        if (churnBaseline) assert.equal(ordinaryChurnResults[0].code, 'BROWSER_BROKER_CAPACITY');
        const retained = await Promise.all([
          returning.open({ action: 'status' }),
          second.open({ action: 'status' }),
        ]);
        assert.deepEqual(
          retained.map((result) => result.structuredContent?.surface?.id),
          [surface, otherOwners[0].surface],
        );
        if (resumedChurn)
          for (const reply of retained)
            assert.equal(reply.structuredContent?.surface?.control, 'AGENT_CONTROL');
      }
      let frameBeforeRelease;
      if (resumedChurn) {
        const screenshot = await second.client.callTool({ name: 'lane_screenshot', arguments: {} });
        assert(!screenshot.isError, screenshot.content[0]?.text);
        frameBeforeRelease = JSON.parse(screenshot.content[1].text).frame;
        assert(frameBeforeRelease);
      }
      const releasedAt = performance.now();
      if (releaseInProcess) {
        const release = await second.open({ action: 'release' });
        assert(!release.isError, release.content[0]?.text);
        assert.equal(release.structuredContent?.released, true);
        // The browser connection is gone and the same MCP process still serves tool requests.
        assert((await second.client.listTools()).tools.some(({ name }) => name === 'lane_open'));
      } else await second.client.close();
      if (commands) {
        const interrupted = await secondStatus;
        assert(
          interrupted === null || interrupted.isError,
          'The held response survived disconnection',
        );
      }
      const thirdStatus = await third.open({ action: 'status' });
      assert.equal(thirdStatus.structuredContent?.surface?.id, otherOwners[1].surface);
      if (resumedChurn) {
        resumedChurnResult.nextOwnerMs = performance.now() - releasedAt;
        await third.client.close();
        const original = releaseInProcess ? second : await connect(otherOwners[0].token);
        const observed = await original.open({ action: 'status' });
        assert.equal(observed.structuredContent?.surface?.id, otherOwners[0].surface);
        assert.equal(observed.structuredContent?.surface?.control, 'DISCONNECTED');
        assert.equal(observed.structuredContent?.recoveryRequired, true);
        const resumed = await original.open({ action: 'resume' });
        assert.equal(resumed.structuredContent?.id, otherOwners[0].surface);
        const oldFrame = await original.client.callTool({
          name: 'lane_click',
          arguments: { frame: frameBeforeRelease, x: 50, y: 40 },
        });
        assert.equal(oldFrame.structuredContent?.code, 'OBSERVATION_REQUIRED');
        assert.equal(oldFrame.structuredContent?.mayHaveExecuted, false);
        const page = rig.context
          .pages()
          .find((candidate) => candidate.url() === origin + '/peer-0');
        assert.equal(await page.locator('input').inputValue(), 'draft from resumed reserved owner');
        resumedChurnResult.sameMcpConnection = releaseInProcess;
        resumedChurnResult.exactDraftPreserved = true;
        resumedChurnResult.staleFrameRejected = true;
      }
      if (commands) {
        await rig.worker.evaluate(() => globalThis.releaseCapacityCommands());
        assert.equal((await firstStatus)?.structuredContent?.surface?.id, surface);
      }
      reserveBoundVerified = true;
    }
  }
  assert.equal(recovery.structuredContent.surface.id, surface);
  let missingWitnessResult;
  if (missingWitness) {
    assert(peers.slice(0, 64).every(({ socket }) => !socket.destroyed));
    if (requireWitnessRelease) {
      const repeated = await lostClients[0].open({ action: 'status' });
      assert.equal(repeated.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
    }
    let deferredRevocationsPersisted = false;
    if (writer) {
      writer.exec('ROLLBACK');
      writer.close();
      writer = undefined;
      const afterUnlock = await returning.open({ action: 'status' });
      assert.equal(afterUnlock.structuredContent?.surface?.id, surface);
      assert.equal(afterUnlock.structuredContent?.coordination?.journal, true);
      if (requireWitnessRelease) {
        const journal = new DatabaseSync(journalPath, { readOnly: true });
        try {
          assert.equal(
            journal
              .prepare('SELECT count(*) AS count FROM sessions WHERE opened=1 AND verified_open=0')
              .get().count,
            2,
          );
          deferredRevocationsPersisted = true;
        } finally {
          journal.close();
        }
      }
    }
    if (requireWitnessRelease) {
      const resident = peers[0];
      resident.socket.end();
      await resident.closed;
      const status = await lostClients[0].open({ action: 'status' });
      assert.equal(status.structuredContent?.surface, null);
      assert.equal(status.structuredContent?.recoveryRequired, true);
      const reset = await lostClients[0].client.callTool({ name: 'lane_close', arguments: {} });
      assert(!reset.isError, reset.content[0].text);
      assert.equal(JSON.parse(reset.content[0].text).sessionReset, true);
    }
    missingWitnessResult = {
      lostResults,
      deferredRevocationsPersisted,
      explicitResetAfterOrdinaryVacancy: requireWitnessRelease,
    };
  }
  if (transient) assert(held && !held.destroyed && !held.writableEnded);
  else assert.equal(await page.locator('input').inputValue(), 'recoverable draft');
  let exactReadAfterJournalRecovery = null;
  if (journalLock) {
    writer.exec('ROLLBACK');
    writer.close();
    writer = undefined;
    const recovered = await returning.open({ action: 'status' });
    assert.equal(recovered.structuredContent?.surface?.id, surface);
    assert.equal(recovered.structuredContent?.coordination.journal, true);
    exactReadAfterJournalRecovery = true;
  }
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      occupiedSlots: 64,
      heldCommands: commands ? 64 : 0,
      journalLock,
      rolloverWitness,
      missingWitnessResult,
      idleReservationResult,
      exactReadAfterJournalRecovery,
      transient,
      transientRelease,
      reserveBoundVerified,
      ordinaryChurn: ordinaryChurnResults,
      resumedChurnResult,
      handshakeDeparture: handshakeResult,
      recoveryWaitOrder,
      reclaimedUnacknowledgedStatus: reserveBoundVerified && commands,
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
  writer?.close();
  if (commands)
    await rig?.worker.evaluate(() => globalThis.releaseCapacityCommands?.()).catch(() => {});
  held?.destroy();
  for (const { socket } of peers) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
