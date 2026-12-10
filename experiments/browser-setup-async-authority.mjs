import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const required = process.argv.includes('--require-current-authority');
const server = createServer((_, reply) => {
  reply.setHeader('Content-Type', 'text/html; charset=utf-8');
  reply.end('<title>Setup authority fixture</title><input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const client = new Client({ name: 'setup-authority-fixture', version: '1' });
let rig;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const take = (page) => button(page, 'Take control');
const handBack = (page) => button(page, 'Hand back to agent');
const signIn = (page) => button(page, 'Sign in at ' + origin + ' in my window');
const offer = (page) => button(page, 'Offer to another agent at ' + origin);

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 14000,
  });
  const a = rig.human2;
  const b = await rig.context.newPage();
  await b.addInitScript(() => {
    if (!globalThis.chrome?.runtime?.sendMessage) return;
    const raw = chrome.runtime.sendMessage;
    const probe = { replies: {} };
    globalThis.authorityProbe = probe;
    chrome.runtime.sendMessage = async function (message, ...rest) {
      const hold = message.op === 'status' && probe.holdStatus;
      const result = await raw.call(this, message, ...rest);
      if (['openSignIn', 'showTab', 'offer'].includes(message.op)) {
        const count = probe.replies[message.op]?.count ?? 0;
        probe.replies[message.op] = { count: count + 1, error: result?.error ?? null };
      }
      if (hold) {
        const gate = Promise.withResolvers();
        probe.heldStatus = { release: gate.resolve, result };
        await gate.promise;
      }
      return result;
    };
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const setupUrl = new URL('setup.html', rig.worker.url()).href;
  await a.goto(setupUrl);
  await a.locator('#origins').fill(origin);
  await a.locator('#consent').check();
  await a.locator('#prepare').click();
  await button(a, 'Websites saved').waitFor();
  const key = join(rig.bridgeState, 'setup-authority.json');
  await createSessionKey(key);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.env.AGENTLANE_TEST_SOURCE ?? '.', 'src/mcp.js')],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: key },
    }),
  );
  const opened = await client.callTool({
    name: 'lane_open',
    arguments: { url: origin + '/agent' },
  });
  assert(!opened.isError, JSON.stringify(opened.structuredContent));
  const page = await rig.ready();
  await page.locator('input').fill('agent draft');
  const readOwner = () =>
    rig.worker.evaluate(() => {
      const [owner] = globalThis.benchLane.sessions.values();
      return {
        session: owner.session,
        surface: owner.surfaceId,
        control: owner.control,
        access: owner.access,
        epoch: owner.controlEpoch,
        offered: Boolean(owner.offered),
      };
    });
  const signInTabs = () =>
    rig.worker.evaluate(async (url) => {
      return (await chrome.tabs.query({})).filter(
        (tab) => tab.url === url || tab.pendingUrl === url,
      ).length;
    }, origin + '/');
  const count = (op) => b.evaluate((op) => globalThis.authorityProbe.replies[op]?.count ?? 0, op);
  const waitReply = async (op, previous) => {
    await b.waitForFunction(
      ({ op, previous }) => globalThis.authorityProbe.replies[op]?.count > previous,
      { op, previous },
    );
    return b.evaluate((op) => globalThis.authorityProbe.replies[op].error, op);
  };

  await b.goto(setupUrl);
  await take(a).click();
  await signIn(b).waitFor();
  const holdStatus = async (title) => {
    await b.evaluate(() => {
      const probe = globalThis.authorityProbe;
      delete probe.heldStatus;
      probe.holdStatus = true;
    });
    await page.evaluate((title) => (document.title = title), title);
    await b.waitForFunction(
      (title) => globalThis.authorityProbe.heldStatus?.result?.sessions?.[0]?.title === title,
      title,
    );
  };
  const releaseStatus = () =>
    b.evaluate(() => {
      const probe = globalThis.authorityProbe;
      probe.holdStatus = false;
      probe.heldStatus.release();
    });
  await holdStatus('Held sign-in observation');
  await handBack(a).click();
  await take(a).waitFor();
  await take(a).click();
  await handBack(a).waitFor();
  await page.evaluate(() => (document.title = 'Current sign-in observation'));
  const beforeSignIn = await signInTabs();
  await b.bringToFront();
  await signIn(b).click();
  const staleSignInError = await waitReply('openSignIn', 0);
  const staleSignInTabs = (await signInTabs()) - beforeSignIn;
  if (required) {
    assert.match(staleSignInError, /Control changed/);
    assert.equal(staleSignInTabs, 0);
  }
  await releaseStatus();
  await b.getByText(/Current sign-in observation.*Your turn/).waitFor();
  let freshSignInTabs = null;
  if (required) {
    const previous = await count('openSignIn');
    await b.bringToFront();
    await signIn(b).click();
    assert.equal(await waitReply('openSignIn', previous), null);
    freshSignInTabs = (await signInTabs()) - beforeSignIn;
    assert.equal(freshSignInTabs, 1);
  }

  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const update = chrome.windows.update;
    globalThis.setupFocusRequests = 0;
    chrome.windows.update = function (id, params, ...rest) {
      if (id === lane.windowId && params.focused) {
        // Count the dispatch without changing headless focus for the following offer trial.
        globalThis.setupFocusRequests++;
        return chrome.windows.get(id);
      }
      return update.call(this, id, params, ...rest);
    };
  });
  await holdStatus('Held locate observation');
  await handBack(a).click();
  await take(a).waitFor();
  await take(a).click();
  await handBack(a).waitFor();
  await page.evaluate(() => (document.title = 'Current locate observation'));
  await button(b, 'Open this tab').click();
  const staleLocateError = await waitReply('showTab', 0);
  const staleFocusRequests = await rig.worker.evaluate(() => globalThis.setupFocusRequests);
  if (required) {
    assert.match(staleLocateError, /Control changed/);
    assert.equal(staleFocusRequests, 0);
  }
  await releaseStatus();
  await b.getByText(/Current locate observation.*Your turn/).waitFor();
  await b.bringToFront();
  await client.close();
  await offer(b).waitFor();
  const original = await readOwner();
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const gate = Promise.withResolvers();
    const original = lane.offer;
    globalThis.setupOfferProbe = { release: gate.resolve, queued: false };
    lane.stage(() => gate.promise);
    lane.offer = function (...args) {
      const result = original.apply(this, args);
      globalThis.setupOfferProbe.queued = true;
      lane.offer = original;
      return result;
    };
  });
  await offer(b).click();
  await rig.worker.evaluate(async () => {
    const deadline = performance.now() + 4000;
    while (!globalThis.setupOfferProbe.queued) {
      if (performance.now() >= deadline) throw Error('Offer did not reach the staging queue');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });
  await button(a, 'Observe only').click();
  await button(a, 'Allow interaction').waitFor();
  assert.equal((await readOwner()).access, 'observe');
  await rig.worker.evaluate(() => globalThis.setupOfferProbe.release());
  const staleOfferError = await waitReply('offer', 0);
  const afterStaleOffer = await readOwner();
  if (required) {
    assert.match(staleOfferError, /Control changed/);
    assert.equal(afterStaleOffer.session, original.session);
    assert.equal(afterStaleOffer.offered, false);
    const previous = await count('offer');
    await offer(b).click();
    assert.equal(await waitReply('offer', previous), null);
  }
  const final = await readOwner();
  assert.equal(final.surface, original.surface);
  assert.equal(final.offered, true);
  assert.notEqual(final.session, original.session);
  assert.equal(final.access, 'observe');
  assert.equal(await page.locator('input').inputValue(), 'agent draft');
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      staleSignInError,
      staleSignInTabs,
      freshSignInTabs,
      staleLocateError,
      staleFocusRequests,
      staleOfferError,
      offeredAfterStaleRequest: afterStaleOffer.offered,
      originalCapabilityRetainedUntilFreshOffer: afterStaleOffer.session === original.session,
      finalOfferPreservedSurfaceAndRestrictedAccess: true,
      bothDraftsPreserved: true,
    }),
  );
} finally {
  await rig?.worker.evaluate(() => globalThis.setupOfferProbe?.release()).catch(() => {});
  await client.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
