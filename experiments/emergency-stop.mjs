// Controlled failure drill with two setup views, a real stdio client, a
// separately scoped SDK client and a disposable extension worker.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { issueGrant } from '../src/platform/grants.js';
import { createRig } from './benchmark/rig.mjs';

let held, rig, client, grant, unused;
let requests = 0;
const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html');
  if (request.url === '/held-navigation') {
    requests++;
    held = response;
    server.emit('started');
    return;
  }
  response.end('<title>Fixture</title><button>Review fixture</button><input value="Human draft">');
});
const message = (page, payload) => page.evaluate((m) => chrome.runtime.sendMessage(m), payload);
const status = (page) => message(page, { op: 'status' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function accepted(page) {
  await page.locator('#consent').check();
  await page.locator('#prepare').click();
  await button(page, 'Websites saved').waitFor();
  assert.equal((await status(page)).bridge, 'connected');
}
async function stopped(page) {
  await page.waitForFunction(async () => {
    const state = await chrome.runtime.sendMessage({ op: 'status' });
    return state?.accessStopped === true && !state.stopping;
  });
  const state = await status(page);
  assert.equal(state.bridge, 'disconnected');
  assert.equal(state.consentRequired, true);
  assert.equal(state.semanticConsent, false);
  assert.equal(await page.locator('#semantic-consent').isChecked(), false);
  assert.equal(await page.locator('#consent').isChecked(), false);
  return state;
}
async function restart(worker, page) {
  await worker.evaluate(() => {
    globalThis.oldWorker = true;
  });
  const internals = await rig.context.newPage();
  await internals.goto('chrome://serviceworker-internals');
  await internals
    .locator('.serviceworker-registration')
    .filter({ hasText: new URL(worker.url()).host })
    .getByRole('button', { name: 'Stop', exact: true })
    .click();
  await page.reload();
  await stopped(page);
  const next = rig.context.serviceWorkers().find((w) => w.url() === worker.url());
  assert(next);
  assert.equal(await next.evaluate(() => Boolean(globalThis.oldWorker)), false);
  await internals.close();
  return next;
}
async function assertHeld(page) {
  const state = await stopped(page);
  assert.equal(state.stopSaveFailed, false);
  assert.equal(state.sessions.length, 2);
  assert.equal(state.sessions.filter((s) => s.uncertain).length, 1);
  for (const s of state.sessions) {
    assert(s.releaseOnly && s.control === 'HUMAN_CONTROL' && !s.review && !s.offered);
    for (const op of ['resume', 'access', 'offer', 'decideReview', 'openSignIn']) {
      const result = await message(page, {
        op,
        session: s.id,
        setupInstance: state.setupVersion.instance,
        surfaceId: s.surfaceId,
        controlEpoch: s.controlEpoch,
        access: 'interact',
      });
      assert.match(result.error, /Browser access stopped/);
    }
  }
  await button(page, 'Release tab to me').nth(1).waitFor();
  assert.equal(await button(page, 'Approve once').count(), 0);
  assert.equal(await button(page, 'Hand back to agent').count(), 0);
  assert.equal(await page.locator('#prepare').isVisible(), false);
  await page.getByText(/An action or input may be incomplete/).waitFor();
  return state.sessions.map((s) => s.surfaceId).sort();
}

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { BrowserClient } = await import('../src/client.js');
  const { human2: popup } = rig;
  let worker = rig.worker;
  const url = new URL('setup.html', worker.url()).href;
  await popup.goto(url);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await accepted(popup);
  assert.equal(await popup.locator('#sdk-state').textContent(), 'On');
  const other = await rig.context.newPage();
  await other.goto(url);
  await button(other, 'Stop browser access').waitFor();
  const probe = new BrowserClient({ ephemeral: true });
  await probe.connect();
  const { environment, grantBinding } = probe;
  probe.close();
  const policy = {
    tenant: 'sample',
    user: 'operator',
    agent: 'test',
    objective: 'catalog',
    readRoles: ['button'],
    origin,
    urls: [origin + '/agent'],
    expiresAt: Date.now() + 120000,
    actions: [{ id: 'review', mode: 'click', role: 'button', name: 'Review fixture', limit: 1 }],
  };
  grant = issueGrant(rig.bridgeState, environment, policy, grantBinding);
  unused = issueGrant(rig.bridgeState, environment, policy, grantBinding);
  client = new BrowserClient({ environment, ephemeral: true, grant });
  await client.call('open', { url: origin + '/agent' });
  const original = await rig.ready();
  const read = await client.call('semantic');
  const target = read.items.find((item) => item.name === 'Review fixture');
  assert(target);
  const { frame } = await client.call('screenshot');
  const proposal = await client.call('semanticReview', {
    id: 'review',
    target,
    frame,
    revision: read.revision,
  });
  assert.equal(proposal.state, 'waiting');
  await button(popup, 'Approve once').waitFor();
  await rig.call('open', { url: origin + '/next' });
  await rig.call('screenshot');
  const before = await status(popup);
  assert.equal(before.activeSessions, 2);
  const nav = once(server, 'started', { signal: AbortSignal.timeout(12000) });
  const interrupted = rig.call('navigate', { url: origin + '/held-navigation' }).then(
    () => false,
    () => true,
  );
  await nav;
  await button(popup, 'Stop browser access').click();
  const surfaces = await assertHeld(popup);
  await assertHeld(other);
  assert.equal(await interrupted, true);
  assert.equal(await original.locator('input').inputValue(), 'Human draft');
  const witness = await worker.evaluate(
    async () => (await chrome.storage.session.get('continuity')).continuity,
  );
  assert(witness.stopped);
  assert.equal(witness.owners.length, 2);
  assert(witness.owners.every((s) => s.releaseOnly && s.failed));
  assert.doesNotMatch(
    JSON.stringify(witness),
    /Review fixture|Human draft|\/agent|\/held-navigation|catalog/,
  );
  assert.equal(
    await worker.evaluate(() =>
      benchConnect().then(
        () => true,
        () => false,
      ),
    ),
    false,
  );
  client.close();
  grant.revoke();
  held.end('<title>Completed later</title><input value="Still here">');
  await popup.waitForFunction(async () => {
    const s = await chrome.runtime.sendMessage({ op: 'status' });
    return (
      s.sessions.some((t) => t.title === 'Completed later') &&
      !s.sessions.some((t) => t.navigationPending)
    );
  });
  worker = await restart(worker, popup);
  assert.deepEqual(await assertHeld(popup), surfaces);
  const oldSetup = await message(popup, {
    op: 'prepare',
    origins: [origin],
    consent: true,
    semanticConsent: true,
    settingsVersion: before.settingsVersion,
  });
  assert(oldSetup.error);
  // Lose one browser rule-removal acknowledgement. Retry through the actual
  // setup surface without returning control to either agent.
  await worker.evaluate(() => {
    const api = chrome.declarativeNetRequest;
    const original = api.updateSessionRules;
    api.updateSessionRules = function (data, ...rest) {
      if (!data.removeRuleIds?.length) return original.call(this, data, ...rest);
      api.updateSessionRules = original;
      return Promise.reject(Error('Controlled rule removal failure'));
    };
  });
  await button(popup, 'Release tab to me').first().click();
  await button(popup, 'Retry releasing tab').waitFor();
  assert.equal((await stopped(popup)).activeSessions, 2);
  assert.equal(await button(popup, 'Hand back to agent').count(), 0);
  for (const remaining of [1, 0]) {
    await button(popup, remaining ? 'Retry releasing tab' : 'Release tab to me').click();
    await popup.waitForFunction(
      (n) => document.querySelectorAll('#session-list > *').length === n,
      remaining,
    );
  }
  assert.equal((await stopped(popup)).activeSessions, 0);
  assert.equal(
    await worker.evaluate(
      async () => (await chrome.declarativeNetRequest.getSessionRules()).length,
    ),
    0,
  );
  assert.equal(await original.locator('input').inputValue(), 'Human draft');
  const late = rig.context.pages().filter((p) => p.url() === origin + '/held-navigation');
  assert.equal(late.length, 1);
  assert.equal(await late[0].locator('input').inputValue(), 'Still here');
  assert.equal(await popup.locator('#semantic-consent').isChecked(), false);
  await popup.locator('#prepare').click();
  await popup
    .locator('#form-error')
    .getByText(/Review and accept/)
    .waitFor();
  await accepted(popup);
  assert.equal((await status(popup)).semanticConsent, false);
  const oldTicket = new BrowserClient({ environment, ephemeral: true, grant: unused });
  try {
    await assert.rejects(oldTicket.connect(), (e) => e.details?.code === 'CAPABILITY_DENIED');
  } finally {
    oldTicket.close();
    unused.revoke();
  }
  const db = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  try {
    assert.deepEqual(
      db
        .prepare("SELECT state FROM operations WHERE op='navigate'")
        .all()
        .map((r) => r.state),
      ['OUTCOME_UNKNOWN'],
    );
  } finally {
    db.close();
  }

  // A write admitted before Stop must not acknowledge the new stop marker.
  await other.reload();
  await button(other, 'Stop browser access').waitFor();
  await worker.evaluate(() => {
    const original = chrome.storage.local.set;
    const gate = Promise.withResolvers();
    globalThis.resumeWrite = gate.resolve;
    chrome.storage.local.set = async function (data, ...args) {
      if (data.startingPolicy) {
        chrome.storage.local.set = original;
        globalThis.inWrite = true;
        await gate.promise;
      }
      return original.call(this, data, ...args);
    };
  });
  const saved = await status(popup);
  const oldWrite = message(popup, {
    op: 'prepare',
    origins: [origin],
    mode: 'selected',
    consent: true,
    semanticConsent: true,
    settingsVersion: saved.settingsVersion,
  });
  const deadline = Date.now() + 8000;
  while (!(await worker.evaluate(() => Boolean(globalThis.inWrite)))) {
    if (Date.now() > deadline) throw Error('Old settings write never entered');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await button(other, 'Stop browser access').click();
  await stopped(other);
  await worker.evaluate(() => globalThis.resumeWrite());
  assert.match((await oldWrite).error, /stopped while saving/);
  await stopped(popup);
  const stored = await worker.evaluate(() =>
    chrome.storage.local.get([
      'lastBrowserStop',
      'acceptedBrowserStop',
      'accessConsentVersion',
      'semanticConsentVersion',
    ]),
  );
  assert(stored.lastBrowserStop && stored.acceptedBrowserStop !== stored.lastBrowserStop);
  assert.equal(stored.accessConsentVersion, 0);
  assert.equal(stored.semanticConsentVersion, 0);
  worker = await restart(worker, popup);
  assert.equal((await status(popup)).activeSessions, 0);
  await accepted(popup);

  // A failed durable write must be visible and block access even after a
  // worker restart with no held tabs. Retry must require fresh consent.
  await worker.evaluate(() => {
    const original = chrome.storage.local.set;
    chrome.storage.local.set = function (data, ...args) {
      if (!data.lastBrowserStop) return original.call(this, data, ...args);
      chrome.storage.local.set = original;
      return Promise.reject(Error('Controlled storage failure'));
    };
  });
  await button(popup, 'Stop browser access').click();
  await popup.locator('#stop-error').waitFor();
  assert.equal((await stopped(popup)).stopSaveFailed, true);
  worker = await restart(worker, popup);
  await popup.locator('#stop-error').waitFor();
  assert.equal((await stopped(popup)).stopSaveFailed, true);
  await button(popup, 'Retry saving stop').click();
  await popup.locator('#stop-error').waitFor({ state: 'hidden' });
  assert.equal((await stopped(popup)).stopSaveFailed, false);
  assert.equal(await rig.human.locator('input').inputValue(), 'Human draft');
  assert.equal(requests, 1);
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      held: surfaces.length,
      interruptedNavigationRequests: requests,
      outcomesUnknown: 1,
      workerRestarts: 3,
      expiredApproval: true,
      oldTicketDenied: true,
      staleSaveDenied: true,
      releaseRetried: true,
      failedStopSaveRecovered: true,
      humanDraftPreserved: true,
      physicalInput: 'not measured',
    }),
  );
} finally {
  client?.close();
  grant?.revoke();
  unused?.revoke();
  await rig?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
