// Real background tab and independent disposable browser. No personal profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromeEnvironment, connectChrome } from 'agentlane/platform';
import { launchFixture } from '../src/platform/isolated.js';
import { executionSession } from '../src/platform/session.js';
import { createRig } from './benchmark/rig.mjs';

let effects = 0;
let visits = 0;
const lateInvalidation = process.argv.includes('--late-invalidation');
const retries = [];
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/ledger' && req.method === 'POST') {
    effects++;
    return res.end('recorded');
  }
  if (req.url !== '/agent') return res.end('<input value="Human draft">');
  visits++;
  res.end(`<!doctype html>
    <style>body{margin:0; height:1300px} html{scroll-behavior:smooth} section{position:absolute;top:980px}</style>
    <h1>Start</h1>
    <section><button>Show venue</button><p hidden role="status">North Hall</p></section>
    <script>
      document.querySelector('button').onclick = async () => {
        await fetch('/ledger',{method:'POST'});
        document.querySelector('p').hidden = false;
      };
    </script>`);
});
const results = [];
const denied = (e) => e.code === 'CAPABILITY_DENIED';
async function run(session, mode) {
  const initial = effects;
  const priorVisits = visits;
  try {
    await session.open();
    if (mode === 'chrome' && lateInvalidation) {
      // Reproduce the event-order race at a deterministic boundary in the
      // disposable test worker, without navigating again or faking a receipt.
      await rig.worker.evaluate(() => {
        const lane = globalThis.benchLane;
        const command = lane.command;
        lane.command = async function (owner, method, ...args) {
          const reply = await command.call(this, owner, method, ...args);
          if (method === 'Runtime.callFunctionOn' && owner.operation?.op === 'semantic') {
            lane.command = command;
            lane.invalidate(owner.tabId, 'synthetic late navigation event');
            globalThis.invalidatedRead = true;
          }
          return reply;
        };
      });
    }
    const top = await session.inspect();
    if (mode === 'chrome' && lateInvalidation) {
      assert.equal(await rig.worker.evaluate(() => globalThis.invalidatedRead), true);
      assert(retries.length >= 1 && retries.length <= 2);
    }
    assert.deepEqual(
      top.items.map((x) => x.name),
      ['Start'],
    );
    assert.equal((await session.observe()).length, 0);
    await assert.rejects(session.screenshot(), denied);
    await assert.rejects(session.scroll('left'), denied);
    assert.equal(session.stats().captures, 0);
    const down = await session.scroll('down');
    assert.deepEqual(down, { status: 'moved', performed: true });
    const delta = await session.inspect({ since: top.cursor });
    assert.equal(delta.kind, 'delta');
    assert.deepEqual(delta.removed, [top.items[0].ref]);
    assert.deepEqual(
      delta.items.map((x) => x.name),
      ['Show venue'],
    );
    const [proposal] = await session.observe();
    assert.equal(proposal.id, 'details');
    const atBottom = await session.scroll('down');
    assert.deepEqual(atBottom, { status: 'unchanged', performed: true });
    await assert.rejects(session.execute(proposal), (e) => e.code === 'TARGET_CHANGED');
    assert.equal(effects, initial);
    const receipt = await session.execute('details', { timeoutMs: 2000 });
    assert.equal(receipt.status, 'verified');
    assert.equal(effects, initial + 1);
    const up = await session.scroll('up');
    assert.equal(up.status, 'moved');
    assert.deepEqual(
      (await session.inspect()).items.map((x) => x.name),
      ['Start'],
    );
    await assert.rejects(session.scroll('up'), denied);
    const stats = session.stats();
    assert.equal(stats.scrollAttempts, 3);
    assert.equal(stats.steps, 4);
    assert.equal(stats.captures, 4);
    assert.equal(stats.inference.calls, 0);
    assert.equal(visits - priorVisits, 1);
    results.push({
      mode,
      visits: visits - priorVisits,
      settlingReads: retries.length,
      scrolls: [down.status, atBottom.status, up.status],
      captures: stats.captures,
      click: receipt.status,
      websiteEffects: effects - initial,
      modelCalls: 0,
      excessDenied: true,
      staleProposalDenied: true,
    });
  } finally {
    await session.close();
  }
}
let rig;
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const policy = {
    tenant: 'test',
    user: 'fixture',
    agent: 'fixture',
    objective: 'details',
    readRoles: ['heading', 'button', 'status'],
    origin,
    urls: [origin + '/agent'],
    maxScrolls: 3,
    expiresAt: Date.now() + 120000,
    actions: [
      {
        id: 'details',
        name: 'Show venue',
        role: 'button',
        mode: 'click',
        approval: 'routine',
        expect: { role: 'status', name: 'North Hall' },
      },
    ],
  };
  const backend = await launchFixture({ origin });
  await run(executionSession({ backend, policy, boundary: 'fixture' }), 'isolated-fixture');
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const popup = rig.human2;
  await popup.goto(new URL('setup.html', rig.worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await popup.locator('#prepare').click();
  await popup.locator('#access-consent').waitFor({ state: 'hidden' });
  const environment = await chromeEnvironment();
  const onEvent = ({ event, attempt }) => {
    if (event === 'observation.retry') retries.push(attempt);
  };
  await run(await connectChrome({ environment, policy, onEvent }), 'chrome');
  assert.equal(await rig.human.locator('input').inputValue(), 'Human draft');
  assert.equal(await rig.human.evaluate(() => scrollY), 0);
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      lateInvalidation,
      results,
      humanDraft: 'intact',
      humanScrollY: 0,
    }),
  );
} finally {
  await rig?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
