import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const peers = [];
const establishedCohort = process.argv.includes('--established');
let rig, contender;
const fixture = createServer((_, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<h1>Connection capacity fixture</h1><input aria-label="Note">');
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    timeout: 12000,
    traceAdmission: true,
  });
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('#origins').fill(origin);
  await setup.locator('#consent').check();
  await setup.locator('#prepare').click();
  await setup.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human.getByRole('textbox', { name: 'Note' }).fill('synthetic human work');
  const owned = await rig.call('open', { url: origin + '/agent' });
  const controlledPage = await rig.ready();
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const cancel = lane.cancel.bind(lane);
    globalThis.capacityFixtureDisconnects = 0;
    lane.cancel = (session) => {
      globalThis.capacityFixtureDisconnects++;
      return cancel(session);
    };
  });
  const endpoint = join(rig.bridgeState, 'browser.sock');
  const start = performance.now();
  for (let i = 0; i < 63; i++) {
    const socket = net.createConnection(endpoint);
    const closed = once(socket, 'close');
    socket.on('error', () => {});
    peers.push({ socket, closed });
    await once(socket, 'connect');
    if (establishedCohort) {
      const status = once(socket, 'data');
      socket.write(JSON.stringify({ id: 'status', op: 'status' }) + '\n');
      assert.equal(JSON.parse((await status)[0].toString()).result?.surface, null);
    } else if (i % 2) {
      // Some clients finish transport discovery, then pause before their first operation.
      const greeting = once(socket, 'data');
      socket.write(JSON.stringify({ id: 'greeting', op: '__hello' }) + '\n');
      assert.equal(JSON.parse((await greeting)[0].toString()).result?.protocol, 2);
    }
  }
  contender = new Client({ name: 'capacity-fixture', version: '1' });
  await contender.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  const contenderStatus = () =>
    contender.callTool({
      name: 'lane_open',
      arguments: { action: 'status' },
    });
  const refusedAt = performance.now();
  const refused = await contenderStatus();
  const refusalMs = performance.now() - refusedAt;
  const controlsAt = performance.now();
  const established = await rig.call('open', { action: 'status' });
  assert.equal(established.surface.id, owned.id);
  const statusAdmission = (await readFile(rig.admissionTrace, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .findLast(({ operation }) => operation === 'status');
  assert.equal(statusAdmission.competing, establishedCohort);
  const handoff = await rig.call('open', { action: 'handoff', reason: 'manual_review' });
  const handoffMs = performance.now() - controlsAt;
  assert.equal(handoff.handoffRequested, true);
  assert.equal(handoff.id, owned.id);
  assert.equal(controlledPage.isClosed(), false);
  await setup.getByRole('button', { name: 'Open this tab', exact: true }).waitFor();

  let provisionalPeersExpired = null;
  if (establishedCohort) {
    // Proven clients outlive the negotiation deadline. Release one slot explicitly.
    await delay(5200);
    assert(peers.every(({ socket }) => !socket.destroyed));
    peers[0].socket.end();
    await peers[0].closed;
  } else {
    const wait = new AbortController();
    provisionalPeersExpired = await Promise.race([
      Promise.all(peers.map(({ closed }) => closed)).then(() => true),
      delay(6200, false, { signal: wait.signal }),
    ]);
    wait.abort();
  }
  const beforeRetry = performance.now();
  const retry = await contenderStatus();
  const recoveryMs = performance.now() - beforeRetry;
  const afterExpiry = await rig.call('open', { action: 'status' });
  assert.equal(afterExpiry.surface.id, owned.id);
  assert.equal(afterExpiry.surface.control, 'HUMAN_CONTROL');
  assert.equal(
    await rig.human.getByRole('textbox', { name: 'Note' }).inputValue(),
    'synthetic human work',
  );
  const chromeDisconnects = await rig.worker.evaluate(() => globalThis.capacityFixtureDisconnects);
  console.log(
    JSON.stringify({
      refusalCode: refused.structuredContent?.code,
      refusalMs,
      handoffMs,
      establishedCohort,
      competing: statusAdmission.competing,
      provisionalPeersExpired,
      elapsedMs: performance.now() - start,
      recoveryMs,
      contenderRecovered: !retry.isError,
      establishedTabPreserved: true,
      chromeDisconnects,
    }),
  );
  assert.equal(refused.structuredContent?.code, 'BROWSER_BROKER_CAPACITY');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  assert.equal(refused.structuredContent?.humanActionRequired, false);
  if (!establishedCohort)
    assert(provisionalPeersExpired, 'Provisional peers kept all broker slots after the deadline.');
  assert.equal(retry.isError ?? false, false);
  assert.equal(JSON.parse(retry.content[0].text).surface, null);
  assert.equal(chromeDisconnects, Number(establishedCohort));
} finally {
  for (const { socket } of peers) socket.destroy();
  await contender?.close();
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
