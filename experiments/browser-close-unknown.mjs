// The native bridge disconnects a one-use socket and suspends a stdio
// client's transient identity. Exercise both paths with one lost reply.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const restart = process.argv.includes('--restart');
const stdio = process.argv.includes('--stdio');
const stall = process.argv.includes('--stall');
const stallDetach = process.argv.includes('--stall-detach');
if (
  process.argv.length !==
  2 + Number(restart) + Number(stdio) + Number(stall) + Number(stallDetach)
)
  throw Error(
    'Usage: node experiments/browser-close-unknown.mjs [--restart] [--stdio] [--stall] [--stall-detach]',
  );
const server = createServer((_, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<title>Draft</title><input>');
});
let rig, client;
try {
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
  const { human2: popup, worker } = rig;
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const status = () => popup.evaluate(() => chrome.runtime.sendMessage({ op: 'status' }));
  await popup.goto(new URL('setup.html', worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await button('Websites saved').waitFor();
  const url = origin + '/agent';
  if (stdio) {
    client = new Client({ name: 'close-receipt', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/mcp.js'],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
        stderr: 'pipe',
      }),
    );
    const opened = await client.callTool({ name: 'lane_open', arguments: { url } });
    assert(!opened.isError);
  } else {
    process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
    const { BrowserClient } = await import('../src/client.js');
    client = new BrowserClient({ ephemeral: true });
    await client.call('open', { url });
  }
  const tab = await rig.ready();
  await tab.locator('input').fill('unsaved draft');
  const before = await status();
  assert.equal(before.sessions[0].control, 'AGENT_CONTROL');
  await worker.evaluate((stall) => {
    const lane = globalThis.benchLane;
    const [owner] = lane.sessions.values();
    const remove = lane.api.tabs.remove.bind(lane.api.tabs);
    const event = owner.transient ? 'suspend' : 'cancel';
    const depart = lane[event].bind(lane);
    let attempts = 0;
    const done = Promise.withResolvers();
    const dispatched = Promise.withResolvers();
    const late = Promise.withResolvers();
    globalThis.removalDispatched = dispatched.promise;
    globalThis.replyLate = () => late.resolve();
    lane.api.tabs.remove = async (id) => {
      if (id === owner.tabId && ++attempts === 1) {
        dispatched.resolve();
        if (stall) await late.promise;
        throw Error('Removal result unavailable');
      }
      return remove(id);
    };
    lane[event] = async (session) => {
      await depart(session);
      if (session === owner.session) done.resolve();
    };
    globalThis.closeReceipt = async () => {
      let timer;
      try {
        await Promise.race([
          done.promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('No disconnect received')), 10000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const rules = await chrome.declarativeNetRequest.getSessionRules();
      return {
        event,
        attempts,
        guarded: rules.some((rule) => rule.condition.tabIds?.includes(owner.tabId)),
      };
    };
  }, stall);
  let plainText;
  const pending = stdio
    ? client.callTool({ name: 'lane_close', arguments: {} }).then((reply) => {
        plainText = reply.content[0]?.text;
        return reply.structuredContent;
      })
    : client.call('close').then(
        () => null,
        (error) => error.details,
      );
  if (stall) {
    await Promise.race([
      worker.evaluate(() => globalThis.removalDispatched),
      pending.then(() => assert.fail('Close ended before the removal attempt')),
    ]);
    // This second identity goes through the ordinary MCP queue. Hold the
    // first reply until the peer has either opened or hit its own deadline.
    const start = performance.now();
    const peer = await rig.call('open', { url: origin + '/peer' }).then(
      (reply) => ({ opened: reply.opened }),
      (error) => ({ opened: false, error: error.name }),
    );
    console.log(JSON.stringify({ peer, waitMs: Math.round(performance.now() - start) }));
    await worker.evaluate(() => globalThis.replyLate());
    assert(peer.opened, 'A stalled close blocked an unrelated owner');
    assert((await rig.call('screenshot')).frame);
    assert((await rig.call('close')).closed);
  }
  const failure = await pending;
  assert(failure);
  const { code, humanActionRequired, mayHaveExecuted, retrySafe } = failure;
  await client.close();
  const { event, attempts, guarded } = await worker.evaluate(() => globalThis.closeReceipt());
  console.log(
    JSON.stringify({ event, code, humanActionRequired, attempts, guarded, closed: tab.isClosed() }),
  );
  assert.equal(event, stdio ? 'suspend' : 'cancel');
  assert.equal(attempts, 1);
  assert(guarded && !tab.isClosed());
  assert.equal(code, 'OPERATION_OUTCOME_UNKNOWN');
  assert(humanActionRequired && mayHaveExecuted && !retrySafe);
  assert.match(failure.message, /may still close.*Release tab to me/);
  if (stdio) assert.equal(plainText, failure.message);
  if (restart) {
    const page = await rig.context.newPage();
    await page.goto('chrome://serviceworker-internals');
    await page
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(worker.url()).host })
      .getByRole('button', { name: 'Stop', exact: true })
      .click();
    await popup.reload();
    await page.close();
  }
  await button('Release tab to me').waitFor();
  const after = await status();
  if (restart) assert.notEqual(after.setupVersion.instance, before.setupVersion.instance);
  const [held] = after.sessions;
  assert.equal(held.surfaceId, before.sessions[0].surfaceId);
  assert.equal(held.control, 'HUMAN_CONTROL');
  assert(held.releaseOnly && held.uncertain && !after.accessStopped);
  assert(!(await button('Hand back to agent').isVisible()));
  let releaseWorker;
  if (stallDetach) {
    releaseWorker = rig.context.serviceWorkers().find((w) => w.url() === worker.url());
    await releaseWorker.evaluate(() => {
      const lane = globalThis.benchLane;
      const [owner] = lane.sessions.values();
      const detach = lane.api.debugger.detach.bind(lane.api.debugger);
      const late = Promise.withResolvers();
      let attempts = 0;
      lane.api.debugger.detach = async (target) => {
        if (target.tabId === owner.tabId && ++attempts === 1) {
          await late.promise;
          throw Error('Detach unavailable');
        }
        return detach(target);
      };
      globalThis.detachEvidence = async (finish) => {
        if (finish) late.resolve();
        const rules = await chrome.declarativeNetRequest.getSessionRules();
        return {
          attempts,
          guarded: rules.some((r) => r.condition.tabIds?.includes(owner.tabId)),
        };
      };
    });
  }
  const started = performance.now();
  await button('Release tab to me').click();
  if (stallDetach) {
    const retry = button('Retry releasing tab');
    const available = await retry.waitFor({ timeout: 16000 }).then(
      () => true,
      () => false,
    );
    const waitMs = Math.round(performance.now() - started);
    const [pending] = (await status()).sessions;
    const proof = await releaseWorker.evaluate(() => globalThis.detachEvidence(false));
    console.log(JSON.stringify({ available, waitMs, ...proof, releasing: pending?.releasing }));
    assert(available && pending.releaseOnly && pending.releaseFailed && !pending.releasing);
    assert.deepEqual(proof, { attempts: 1, guarded: true });
    assert.equal(await tab.locator('input').inputValue(), 'unsaved draft');
    await retry.click();
  }
  await popup.waitForFunction(
    async () => (await chrome.runtime.sendMessage({ op: 'status' })).activeSessions === 0,
  );
  if (stallDetach) {
    const proof = await releaseWorker.evaluate(() => globalThis.detachEvidence(true));
    assert.deepEqual(proof, { attempts: 2, guarded: false });
    assert.equal((await status()).activeSessions, 0);
  }
  assert.equal(await tab.locator('input').inputValue(), 'unsaved draft');
  console.log(JSON.stringify({ restart, released: true, draftPreserved: true }));
} finally {
  await client?.close();
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
