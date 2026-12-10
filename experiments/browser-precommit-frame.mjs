import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const refusalRequired = process.argv.includes('--require-refusal');
const iframe = process.argv.includes('--iframe');
const effectPaths = [];
let held;
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/pending') {
    held = response;
    server.emit('held');
    return;
  }
  if (request.url.startsWith('/effect/')) {
    effectPaths.push(request.url);
    server.emit('effect');
    response.writeHead(204).end();
    return;
  }
  response.end(
    request.url === '/agent'
      ? `<button style="position:absolute;left:100px;top:90px;width:220px;height:70px">Read original</button>
    <script>
      document.querySelector('button').onpointerdown = () => fetch('/effect/original');
    </script>${iframe ? '<iframe src="/initial-child" style="margin-top:180px"></iframe>' : ''}`
      : '<input aria-label="Draft">',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;

async function click(frame) {
  const previousEffects = effectPaths.length;
  const start = performance.now();
  const reply = await rig.call('click', { frame, x: 170, y: 120 }).then(
    () => ({ accepted: true }),
    (error) => ({ accepted: false, code: error.name }),
  );
  const replyMs = performance.now() - start;
  if (reply.accepted && effectPaths.length === previousEffects) {
    try {
      await once(server, 'effect', { signal: AbortSignal.timeout(750) });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
  return { ...reply, replyMs, effects: effectPaths.slice(previousEffects) };
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 16000,
  });
  await rig.human.locator('input').fill('synthetic human draft');
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  const control = await click((await rig.call('screenshot')).frame);
  assert.deepEqual(control.effects, ['/effect/original']);
  const shot = await rig.call('screenshot');
  await rig.worker.evaluate(() => {
    const [owner] = globalThis.benchLane.sessions.values();
    globalThis.precommitProbe = { owner, starts: 0 };
    chrome.debugger.onEvent.addListener((source, method, event) => {
      if (
        source.tabId === owner.tabId &&
        !source.sessionId &&
        method === 'Page.frameStartedNavigating' &&
        new URL(event.url).pathname === '/pending'
      )
        globalThis.precommitProbe.starts++;
    });
  });
  const requested = once(server, 'held', { signal: AbortSignal.timeout(8000) });
  await page.evaluate((iframe) => {
    setTimeout(() => {
      if (iframe) document.querySelector('iframe').src = '/pending';
      else location.assign('/pending');
    }, 0);
  }, iframe);
  await requested;
  const before = await rig.worker.evaluate(async (origin) => {
    const probe = globalThis.precommitProbe;
    const tab = await chrome.tabs.get(probe.owner.tabId);
    return {
      oldDocumentStillCommitted: tab.url === origin + '/agent',
      pendingUrlVisible: tab.pendingUrl === origin + '/pending',
      earlyEvents: probe.starts,
      frameStillActive: Boolean(probe.owner.frame),
    };
  }, origin);
  assert.equal(before.oldDocumentStillCommitted, true);
  assert.equal(before.earlyEvents, 1);
  const precommit = await click(shot.frame);
  if (refusalRequired) {
    assert.equal(precommit.code, 'OBSERVATION_REQUIRED');
    assert.equal(precommit.effects.length, 0);
  }
  const refreshWhilePending = await rig.call('screenshot').then(
    () => ({ accepted: true }),
    (error) => ({ accepted: false, code: error.name }),
  );
  if (refusalRequired) {
    if (iframe) assert.equal(refreshWhilePending.accepted, true);
    else assert.equal(refreshWhilePending.code, 'OBSERVATION_REQUIRED');
  }
  held.end(`<button style="position:absolute;left:100px;top:90px;width:220px;height:70px">Read new</button>
  <script>document.querySelector('button').onpointerdown = () => fetch('/effect/new');</script>`);
  const loaded = iframe ? page.frameLocator('iframe') : page;
  await loaded.getByText('Read new').waitFor();
  const recovered = await click((await rig.call('screenshot')).frame);
  assert.deepEqual(recovered.effects, [iframe ? '/effect/original' : '/effect/new']);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      iframe,
      controls: { before: control, after: recovered },
      before,
      precommit,
      refreshWhilePending,
      humanFieldPreserved: true,
    }),
  );
} finally {
  if (held && !held.writableEnded) held.end();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
