import { fixtureBrowserEnvironment } from './native-host-fixture.mjs';
// Actual MV3 termination + browser relaunch, synthetic disposable profile only.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { resolve, join, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { createSessionKey } from '../src/session-key.js';
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/seed')
    res.setHeader('Set-Cookie', 'continuity_fixture=synthetic; HttpOnly; SameSite=Lax; Path=/');
  if (req.url === '/auth-check') {
    res.end(
      req.headers.cookie?.includes('continuity_fixture=synthetic') ? 'AUTHENTICATED' : 'MISSING',
    );
    return;
  }
  res.end('<input value="synthetic state"><h1>Lifecycle fixture</h1>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
let rig, client, restored;
const result = { physicalHuman: 'pending' };
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000, headed: false });
  await rig.call('close');
  const key = join(rig.bridgeState, 'lifecycle.json');
  await createSessionKey(key);
  const connect = async () => {
    const c = new Client({ name: 'lifecycle', version: '1' });
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
      }),
    );
    return c;
  };
  const raw = async (op, args = {}) => client.callTool({ name: 'lane_' + op, arguments: args });
  const call = async (op, args = {}) => {
    const r = await raw(op, args);
    assert(!r.isError, r.content[0].text);
    return JSON.parse(r.content[op === 'screenshot' ? 1 : 0].text);
  };
  client = await connect();
  await call('open', { url: origin + '/agent' });
  await rig.context
    .pages()
    .find((p) => p.url() === origin + '/agent')
    ?.waitForLoadState();
  const shot = await call('screenshot');
  await rig.worker.evaluate(() => (globalThis.terminationProbe = 'old-worker'));
  const old = await rig.worker.evaluate(async () => ({
    owner: [...benchLane.sessions.values()][0].tabId,
    witness: (await chrome.storage.session.get('continuity')).continuity,
  }));
  assert(old.witness.owners.length === 1);
  const internals = await rig.context.newPage();
  await internals.goto('chrome://serviceworker-internals');

  const row = internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(rig.worker.url()).host });

  await row.getByRole('button', { name: 'Stop', exact: true }).click();
  await client.close();
  client = null;
  const setup = await rig.context.newPage();
  await setup.goto(new URL('setup.html', rig.worker.url()).href);

  const worker = rig.context.serviceWorkers().find((w) => w.url() === rig.worker.url());
  assert.equal(
    await worker.evaluate(() => globalThis.terminationProbe),
    undefined,
    'worker globals actually lost',
  );
  result.actualWorkerGlobalsLost = true;
  const handback = setup.getByRole('button', { name: 'Hand back to agent', exact: true });
  await handback.waitFor();
  const state = await worker.evaluate(() =>
    [...benchLane.sessions.values()].map((s) => ({ tab: s.tabId, control: s.control })),
  );
  assert.deepEqual(state, [{ tab: old.owner, control: 'HUMAN_CONTROL' }]);
  result.actualWorkerTerminationReconcilesExactTarget = true;
  // The setup control is the human authorization surface; agent calls cannot resume.
  await worker.evaluate(() => benchConnect());
  client = await connect();
  const refused = await raw('open', { url: origin + '/must-not-navigate' });
  assert(refused.isError);
  result.handbackRequired = true;
  await handback.click();
  await setup.getByRole('button', { name: 'Take control', exact: true }).waitFor();
  assert.deepEqual(
    await worker.evaluate(() =>
      [...benchLane.sessions.values()].map((s) => ({ tab: s.tabId, control: s.control })),
    ),
    [{ tab: old.owner, control: 'DISCONNECTED' }],
  );
  const recovered = await call('open', { url: origin + '/must-not-navigate' });
  assert(recovered.recovered);
  assert.equal(recovered.opened, false);
  assert((await raw('type', { frame: shot.frame, text: 'must not run' })).isError);
  await call('screenshot');
  result.staleFrameFenced = true;
  assert(rig.context.pages().some((p) => p.url() === origin + '/agent'));
  result.noNavigationReplay = true;
  // Actual renderer crash must not redirect ownership to another tab.
  const page = rig.context.pages().find((p) => p.url() === origin + '/agent');
  const renderer = await rig.context.newCDPSession(page);
  await Promise.race([
    renderer.send('Page.crash').catch(() => {}),
    new Promise((r) => setTimeout(r, 1000)),
  ]);
  const crash = await raw('screenshot');
  assert(crash.isError);
  result.actualRendererCrashFailsSafely = true;
  await client.close();
  client = null;
  const profile = dirname(rig.bridgeState),
    extension = join(profile, 'extension');
  await rig.context.close();
  const launch = async () =>
    chromium.launchPersistentContext(profile, {
      env: await fixtureBrowserEnvironment(profile),
      chromiumSandbox: true,
      headless: true,
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        '--restore-last-session',
      ],
    });
  restored = await launch();
  const restartedWorker =
    restored.serviceWorkers()[0] || (await restored.waitForEvent('serviceworker'));
  const restartSetup = await restored.newPage();
  await restartSetup.goto(new URL('setup.html', restartedWorker.url()).href);
  await restartSetup.waitForSelector('#prepare:not([disabled])');
  assert.equal(await restartedWorker.evaluate(() => benchLane.sessions.size), 0);
  assert.equal(
    await restartedWorker.evaluate(async () =>
      Boolean((await chrome.storage.session.get('continuity')).continuity),
    ),
    false,
  );
  const auth = await restored.newPage();
  await auth.goto(origin + '/auth-check');
  assert.equal(await auth.locator('body').innerText(), 'AUTHENTICATED');
  result.chromeRestartRetainsSyntheticAuthentication = true;
  result.chromeRestartDoesNotAdoptRestoredTargets = true;
  result.chromeRestartTabCount = restored.pages().length;
  await restartSetup.locator('#origins').fill(origin);
  await restartSetup.locator('#consent').check();
  await restartSetup.locator('#prepare').click();
  await restartSetup.waitForFunction(
    () => document.querySelector('#connection-label').textContent === 'Connected',
  );
  client = await connect();
  const lost = await raw('open', { url: origin + '/must-not-replay' });
  assert(lost.isError);
  assert.equal(lost.structuredContent.code, 'SESSION_RECOVERY_FAILED');
  result.chromeRestartLogicalSessionFailsClosed = true;
  await client.close();
  client = null;
  // Crash only this disposable browser PID obtained from its own CDP connection.
  const browserControl = await restored.browser().newBrowserCDPSession();
  const processes = await browserControl.send('SystemInfo.getProcessInfo');
  const browserPid = processes.processInfo.find((p) => p.type === 'browser').id;
  const disconnected = new Promise((r) => restored.browser().once('disconnected', r));
  process.kill(browserPid, 'SIGKILL');
  await disconnected;
  restored = null;
  restored = await launch();
  const crashedWorker =
    restored.serviceWorkers()[0] || (await restored.waitForEvent('serviceworker'));
  const crashSetup = await restored.newPage();
  await crashSetup.goto(new URL('setup.html', crashedWorker.url()).href);
  await crashSetup.waitForSelector('#prepare:not([disabled])');
  assert.equal(await crashedWorker.evaluate(() => benchLane.sessions.size), 0);
  result.actualBrowserCrashFailsClosed = true;
  console.log(JSON.stringify(result, null, 2));
} finally {
  await mkdir('artifacts/lifecycle', { recursive: true });
  await writeFile('artifacts/lifecycle/result.json', JSON.stringify(result, null, 2));
  await client?.close().catch(() => {});
  await restored?.close().catch(() => {});
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
