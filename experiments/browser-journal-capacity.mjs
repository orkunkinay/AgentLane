import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const root = await mkdtemp(join(tmpdir(), 'al-journal-capacity-'));
const restartAfterClose = process.argv.includes('--restart-after-close');
const probeNegotiation = process.argv.includes('--persistent-negotiation');
const full = join(root, 'limit');
const errors = join(root, 'sqlite-errors');
let rig,
  journal,
  effects = 0;
const clients = [];
const fixture = createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/save') {
    effects++;
    return response.end('Saved');
  }
  response.setHeader('Content-Type', 'text/html');
  response.end(
    '<button style="width:160px;height:80px" onclick="fetch(\'/save\',{method:\'POST\'})">Save</button>',
  );
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;

async function until(check) {
  const end = performance.now() + 4000;
  do {
    if (await check()) return;
    await delay(15);
  } while (performance.now() < end);
  throw Error('Expected state did not arrive.');
}
const call = (client, name, args = {}) =>
  client.callTool({ name: 'lane_' + name, arguments: args });
async function result(client, name, args = {}) {
  const reply = await call(client, name, args);
  assert(!reply.isError, reply.content[0].text);
  return JSON.parse(reply.content[name === 'screenshot' ? 1 : 0].text);
}
async function connect() {
  const client = new Client({ name: 'journal-capacity-fixture', version: '1' });
  clients.push(client);
  const sessionFile = join(rig.bridgeState, 'fixture-session-' + clients.length);
  await createSessionKey(sessionFile);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: sessionFile },
    }),
  );
  return client;
}

try {
  await Promise.all(
    ['extension', 'src', 'package.json'].map((name) =>
      cp(name, join(root, name), { recursive: true }),
    ),
  );
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  const storePath = join(root, 'src/broker-store.js');
  const source = await readFile(storePath, 'utf8');
  const anchor = '    const generation = randomUUID();';
  const admission = '          beforeCommit?.();';
  const completion = '      const update = db.prepare(';
  const registration =
    '          row = { session: randomUUID(), client: randomUUID(), opened: 0 };';
  for (const token of [anchor, admission, completion, registration])
    assert.equal(source.split(token).length, 2);
  // Ask SQLite itself to reject an allocation after imposing a connection-local page cap.
  await writeFile(
    storePath,
    "import { existsSync, appendFileSync } from 'node:fs';\n" +
      source
        .replace(
          anchor,
          `
    db.exec('CREATE TABLE IF NOT EXISTS capacity_fixture (value BLOB)');
    const max = db.prepare('PRAGMA max_page_count').get().max_page_count;
    function exhaustCapacity() {
      if (!existsSync(${JSON.stringify(full)})) return;
      db.exec('PRAGMA max_page_count=' + db.prepare('PRAGMA page_count').get().page_count);
      try {
        db.exec('INSERT INTO capacity_fixture VALUES (zeroblob(262144))');
      } catch (error) {
        appendFileSync(${JSON.stringify(errors)}, String(error.errcode & 255) + '\\n');
        throw error;
      } finally {
        db.exec('PRAGMA max_page_count=' + max);
      }
      throw Error('Expected a SQLite page capacity error');
    }
${anchor}`,
        )
        .replace(admission, admission + '\n          exhaustCapacity();')
        .replace(
          registration,
          (probeNegotiation ? '          exhaustCapacity();\n' : '') + registration,
        )
        .replace(completion, '      exhaustCapacity();\n' + completion),
  );

  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    timeout: 10000,
    sourceRoot: root,
  });
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();

  const delivery = await connect();
  const peer = await connect();
  const first = await result(delivery, 'open', { url: origin + '/agent' });
  const second = await result(peer, 'open', { url: origin + '/next' });
  await until(() => rig.context.pages().some((page) => page.url() === origin + '/next'));
  const firstFrame = (await result(delivery, 'screenshot')).frame;
  const secondFrame = (await result(peer, 'screenshot')).frame;
  assert(typeof first.id === 'string' && typeof second.id === 'string');
  assert.notEqual(first.id, second.id);
  journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const pending = journal.prepare("SELECT id, state FROM operations WHERE op='click'");
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const run = lane.run.bind(lane);
    lane.run = async (message) => {
      if (message.op !== 'click') return run(message);
      lane.run = run;
      const reply = await run(message);
      await new Promise((release) => {
        globalThis.releaseCapacityReceipt = release;
      });
      return reply;
    };
  });
  const gesture = (frame) => ({ frame, x: 50, y: 40 });
  const inFlight = call(delivery, 'click', gesture(firstFrame));
  await until(
    async () =>
      effects === 1 &&
      (await rig.worker.evaluate(() => Boolean(globalThis.releaseCapacityReceipt))),
  );
  assert.equal(pending.all().length, 1);
  await writeFile(full, '', { mode: 0o600 });
  const deniedAt = performance.now();
  const refused = await call(peer, 'click', gesture(secondFrame));
  const deniedMs = performance.now() - deniedAt;
  assert.equal(refused.structuredContent?.code, 'BROWSER_JOURNAL_UNAVAILABLE');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  assert.equal(pending.all().length, 1);
  let nextClient;
  const sessions = journal.prepare('SELECT COUNT(*) AS count FROM sessions');
  const previousCount = sessions.get().count;
  if (probeNegotiation) {
    nextClient = await connect();
    const refusedAt = performance.now();
    const denied = await call(nextClient, 'open', { url: origin + '/auth' });
    const rejectedMs = performance.now() - refusedAt;
    const leakedSqlite = /sqlite|(?:database|disk).*full/i.test(denied.content[0].text);
    console.log(
      JSON.stringify({
        persistentRefusal: denied.structuredContent?.code,
        leakedSqlite,
        rejectedMs,
      }),
    );
    assert.equal(denied.structuredContent?.code, 'BROWSER_JOURNAL_UNAVAILABLE');
    assert.equal(denied.structuredContent?.mayHaveExecuted, false);
    assert.equal(leakedSqlite, false);
    assert.equal(sessions.get().count, previousCount);
    assert.equal(
      rig.context.pages().some((page) => page.url() === origin + '/auth'),
      false,
    );
  }

  const acknowledgementAt = performance.now();
  await rig.worker.evaluate(() => globalThis.releaseCapacityReceipt());
  const uncertain = await inFlight;
  const acknowledgementMs = performance.now() - acknowledgementAt;
  assert.equal(uncertain.structuredContent?.mayHaveExecuted, true);
  assert.equal(uncertain.structuredContent?.code, 'OPERATION_OUTCOME_UNKNOWN');
  const operationId = uncertain.structuredContent.operationId;
  assert.deepEqual({ ...pending.get() }, { id: operationId, state: 'RUNNING' });

  const status = await call(delivery, 'open', { action: 'status' });
  const handoff = await call(delivery, 'open', { action: 'handoff', reason: 'manual_review' });
  const closed = await call(peer, 'close');
  const controls = [status, handoff, closed].map(
    (reply) => reply.structuredContent?.code ?? 'allowed',
  );
  const sqliteCodes = (await readFile(errors, 'utf8')).trim().split('\n').map(Number);
  assert(sqliteCodes.length >= 2 && sqliteCodes.every((code) => code === 13));
  const handoffPagePreserved = rig.context.pages().some((page) => page.url() === origin + '/agent');
  const outcomes = {
    controls,
    deniedMs,
    acknowledgementMs,
    sqliteCodes,
    effects,
    handoffPagePreserved,
  };
  console.log(JSON.stringify(outcomes));
  assert.deepEqual(controls, ['allowed', 'allowed', 'allowed']);
  const readReply = (reply) => JSON.parse(reply.content[0].text);
  for (const control of [status, handoff, closed])
    assert.equal(readReply(control).coordination.journal, false);
  assert.equal(readReply(handoff).handoffRequested, true);
  assert.equal(readReply(closed).closed, true);
  await until(() => setup.getByRole('button', { name: 'Open this tab', exact: true }).isVisible());
  assert.equal((await call(delivery, 'close')).structuredContent?.code, 'HUMAN_CONTROL');
  assert.equal(
    rig.context.pages().some((page) => page.url() === origin + '/next'),
    false,
  );
  assert.equal(handoffPagePreserved, true);

  const recoveredAt = performance.now();
  await rm(full);
  if (restartAfterClose) {
    assert.equal(
      journal.prepare('SELECT COUNT(*) AS count FROM sessions WHERE opened=1').get().count,
      2,
    );
    const brokerPid = Number(await readFile(rig.nativePidFile, 'utf8'));
    assert(Number.isSafeInteger(brokerPid) && brokerPid > 1 && brokerPid !== process.pid);
    process.kill(brokerPid, 'SIGKILL');
    await until(
      async () =>
        Number(await readFile(rig.nativePidFile, 'utf8')) !== brokerPid &&
        (await rig.worker.evaluate(() => globalThis.benchBridge() === 'connected')),
    );
    const survivor = await result(peer, 'open', { action: 'status' });
    assert.equal(survivor.recoveryRequired, true);
    assert.equal(survivor.surface, null);
    const cannotResume = await call(peer, 'open', { action: 'resume' });
    assert.equal(cannotResume.structuredContent?.code, 'SESSION_RECOVERY_FAILED');
    assert.equal(
      rig.context.pages().some((page) => page.url() === origin + '/next'),
      false,
    );
    const reset = await result(peer, 'close');
    assert.equal(reset.sessionReset, true);
    console.log(
      JSON.stringify({
        staleClosedMarkerAfterRestart: true,
        explicitResetMs: performance.now() - recoveredAt,
      }),
    );
  }
  const recoveredStatus = await result(peer, 'open', { action: 'status' });
  assert.equal(recoveredStatus.coordination.journal, true);
  assert.equal(recoveredStatus.surface, null);
  assert.equal(
    journal.prepare('SELECT COUNT(*) AS count FROM sessions WHERE opened=1').get().count,
    1,
  );
  const fresh = await result(peer, 'open', { url: origin + '/next' });
  assert.notEqual(fresh.id, second.id);
  const recoveredMs = performance.now() - recoveredAt;
  assert.deepEqual({ ...pending.get() }, { id: operationId, state: 'OUTCOME_UNKNOWN' });
  assert.equal(effects, 1);
  if (nextClient) {
    const { opened } = await result(nextClient, 'open', { url: origin + '/auth' });
    assert.equal(opened, true);
    await until(() => rig.context.pages().some((page) => page.url() === origin + '/auth'));
    assert.equal(rig.context.pages().filter((page) => page.url() === origin + '/auth').length, 1);
    assert.equal(sessions.get().count, previousCount + 1);
    console.log(
      JSON.stringify({ sameCapabilityRecovered: true, recoveryRegisteredOneSession: true }),
    );
  }
  console.log(
    JSON.stringify({
      recoveredMs,
      effectsAfterRecovery: effects,
      exactReceiptReconciled: true,
      closedMarkerReconciled: true,
    }),
  );
} finally {
  await rm(full, { force: true });
  journal?.close();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  await new Promise((done) => fixture.close(done));
  await rm(root, { recursive: true, force: true });
}
