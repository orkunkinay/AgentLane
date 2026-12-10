import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const expectFiltered = process.argv.includes('--require-filtered-events');
const rounds = 5;
const receipts = [];
let held;
let rig;
const peer = new Client({ name: 'child-coexistence-fixture', version: '1' });
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  const { pathname, search } = new URL(request.url, 'http://localhost');
  if (pathname === '/child' && search) {
    held = response;
    server.emit('held');
    return;
  }
  if (pathname.startsWith('/receipt/')) {
    receipts.push(pathname);
    server.emit('receipt');
    response.writeHead(204).end();
    return;
  }
  if (pathname === '/agent' || pathname === '/peer') {
    response.end(`<button style="position:absolute;left:100px;top:90px;width:220px;height:70px">Read</button>
      ${pathname === '/agent' ? '<iframe src="/child" style="margin-top:180px"></iframe><input type="file" style="position:absolute;left:100px;top:480px">' : ''}
      <script>document.querySelector('button').onclick = () => fetch('/receipt${pathname}');</script>`);
    return;
  }
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

async function peerCall(op, args) {
  const r = await peer.callTool({ name: 'lane_' + op, arguments: args });
  assert(!r.isError, JSON.stringify(r.structuredContent));
  return op === 'screenshot' ? JSON.parse(r.content[1].text) : r.structuredContent;
}
const point = { x: 170, y: 120 };

function waitReceipt(path, start) {
  return (async () => {
    const until = AbortSignal.timeout(3000);
    while (!receipts.slice(start).includes(path)) await once(server, 'receipt', { signal: until });
  })();
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 16000,
    resourceMode: 'conserve',
  });
  const listeningForTabUpdates = () =>
    rig.worker.evaluate(() => chrome.tabs.onUpdated.hasListeners());
  assert.equal(await listeningForTabUpdates(), false);
  await rig.human.locator('input').fill('synthetic human draft');
  await rig.call('open', { url: origin + '/agent' });
  const busy = await rig.ready();
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  await peerCall('open', { url: origin + '/peer' });
  const listeningWithOwnedTabs = await listeningForTabUpdates();
  if (expectFiltered) assert(listeningWithOwnedTabs);

  await rig.worker.evaluate(() => {
    const probe = { debuggerEvents: 0, stateChangedMessages: 0 };
    globalThis.childCoexistenceProbe = probe;
    const sendMessage = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = function (message, ...args) {
      if (message?.op === 'stateChanged') probe.stateChangedMessages++;
      return sendMessage.call(this, message, ...args);
    };
    chrome.debugger.onEvent.addListener(() => probe.debuggerEvents++);
  });

  const records = [];
  for (let round = 0; round < rounds; round++) {
    const snapshotsStarted = performance.now();
    const [busyShot, peerShot] = await Promise.all([
      rig.call('screenshot', { guardPoint: point }),
      peerCall('screenshot', {}),
    ]);
    const snapshotMs = performance.now() - snapshotsStarted;
    const requested = once(server, 'held', { signal: AbortSignal.timeout(5000) });
    await busy.locator('iframe').evaluate((element, round) => {
      element.src = '/child?round=' + round;
    }, round);
    await requested;
    const before = receipts.length;
    const peerStart = performance.now();
    const [busyCode] = await Promise.all([
      rig.call('click', { frame: busyShot.frame, ...point }).then(
        () => 'accepted',
        (error) => error.name,
      ),
      peerCall('click', { frame: peerShot.frame, ...point }),
    ]);
    await waitReceipt('/receipt/peer', before);
    const peerClickMs = performance.now() - peerStart;
    assert.equal(busyCode, 'OBSERVATION_REQUIRED');
    assert.deepEqual(receipts.slice(before), ['/receipt/peer']);
    held.end('<p>Child loaded ' + round + '</p>');
    await busy
      .frameLocator('iframe')
      .getByText('Child loaded ' + round)
      .waitFor();
    records.push({ snapshotMs, peerClickMs, busyCode });
  }
  const fresh = await rig.call('screenshot', { guardPoint: point });
  const before = receipts.length;
  await rig.call('click', { frame: fresh.frame, ...point });
  await waitReceipt('/receipt/agent', before);

  const events = await rig.worker.evaluate(() => globalThis.childCoexistenceProbe);
  if (expectFiltered)
    assert(
      events.stateChangedMessages < events.debuggerEvents,
      'Debugger traffic still produced a notification for every event',
    );
  // A new observation can support a stable top-level control with the child still loading.
  const requested = once(server, 'held', { signal: AbortSignal.timeout(5000) });
  await busy.locator('iframe').evaluate((element) => {
    element.src = '/child?reobserve';
  });
  await requested;
  const renewed = await rig.call('screenshot', { guardPoint: point });
  const reobservedAt = receipts.length;
  await rig.call('click', { frame: renewed.frame, ...point });
  await waitReceipt('/receipt/agent', reobservedAt);
  assert.equal(held.writableEnded, false);
  held.end('<p>Reobserved child</p>');
  await busy.frameLocator('iframe').getByText('Reobserved child').waitFor();

  // With no MCP operation in progress, live session title changes still reach setup.
  const setup = rig.human2;
  await setup.goto(new URL('setup.html', rig.worker.url()).href);
  await setup.locator('.session-row').first().waitFor();
  await busy.evaluate(() => {
    document.title = 'Updated fixture title';
  });
  const row = setup.locator('.session-row').filter({ hasText: 'Updated fixture title' });
  const liveTitleRefreshed = await row
    .getByText(/Agent in control/)
    .waitFor({ timeout: 1200 })
    .then(
      () => true,
      (error) => {
        if (error.name !== 'TimeoutError') throw error;
        return false;
      },
    );
  if (expectFiltered) assert(liveTitleRefreshed);

  const chooser = await rig.call('screenshot');
  await rig.call('click', { frame: chooser.frame, x: 146, y: 487 }).catch(() => {});
  await row.getByText(/Your turn/).waitFor();
  await row.getByText('Review the browser authentication or dialog requirement.').waitFor();
  await row.getByRole('button', { name: 'Release tab to me' }).click();
  await peerCall('close', {});
  await setup.locator('#sessions').waitFor({ state: 'hidden' });
  assert.equal(await listeningForTabUpdates(), false);

  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      records,
      events,
      peerReads: receipts.filter((path) => path === '/receipt/peer').length,
      busyReadsAfterSettlement: 1,
      busyReadsAfterReobservationWhileChildPending: 1,
      liveTitleRefreshed,
      modalHandoffRendered: true,
      listeningWithOwnedTabs,
      listeningWithoutOwnedTabs: false,
      humanFieldPreserved: true,
    }),
  );
} finally {
  if (held && !held.writableEnded) held.end();
  await peer.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
