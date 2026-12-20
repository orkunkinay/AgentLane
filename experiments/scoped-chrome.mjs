// Real broker/extension in a disposable Chrome profile. The popup clicks here
// stand in for a human decision. No private Chrome or AI provider is involved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startFixture } from './comparison/fixture.mjs';
import { createRig } from './benchmark/rig.mjs';
import { issueGrant } from '../src/platform/grants.js';

const fixture = await startFixture();
const { origin, receipts } = fixture;
let rig, client;
const run = async () => {
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 12000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const { BrowserClient } = await import('../src/client.js');
  const popup = rig.human2;
  await popup.goto(new URL('setup.html', rig.worker.url()).href);
  await popup.locator('#origins').fill(origin);
  assert.equal(await popup.locator('#semantic-consent').isChecked(), false);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.locator('#access-consent').waitFor({ state: 'hidden' });
  const probe = new BrowserClient({ ephemeral: true });
  await probe.connect();
  const environment = probe.environment;
  let binding = probe.grantBinding;
  probe.close();
  const policy = {
    tenant: 'sample',
    user: 'operator',
    agent: 'test',
    objective: 'catalog',
    readRoles: ['button', 'textbox', 'status', 'text', 'heading'],
    origin,
    urls: [origin + '/agent'],
    expiresAt: Date.now() + 120000,
    actions: [
      {
        id: 'query',
        mode: 'fill',
        role: 'textbox',
        name: 'Name',
        value: 'AgentLane fixture',
        approval: 'routine',
        limit: 5,
      },
      { id: 'submit', mode: 'click', role: 'button', name: 'Submit', limit: 5 },
    ],
  };
  function connect() {
    const grant = issueGrant(rig.bridgeState, environment, policy, binding);
    client = new BrowserClient({ environment, ephemeral: true, grant });
    return grant;
  }
  const open = () => client.call('open', { url: origin + '/agent' });
  const first = connect();
  await assert.rejects(open(), (e) => e.details?.code === 'CAPABILITY_DENIED');
  client.close();
  first.revoke();
  await popup.reload();
  await popup.locator('#browser-settings > summary').click();
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await popup.locator('#prepare').click();
  await popup.getByText('Websites saved', { exact: true }).waitFor();
  await popup.reload();
  await popup.waitForFunction(() => document.querySelector('#semantic-consent').checked);
  const after = new BrowserClient({ ephemeral: true });
  await after.connect();
  assert.notDeepEqual(after.grantBinding, binding);
  const oldTicket = connect();
  await assert.rejects(client.connect(), (e) => e.details?.code === 'CAPABILITY_DENIED');
  client.close();
  oldTicket.revoke();
  binding = after.grantBinding;
  after.close();
  const grant = connect();
  const opened = await open();
  assert(opened.opened);
  const page = await rig.ready();
  // Opening is acknowledged to the browser client before the popup refresh.
  // The worker must refuse a concurrent attempt even before that view catches up.
  const locked = await popup.evaluate(async (origin) => {
    const current = await chrome.runtime.sendMessage({ op: 'status' });
    return chrome.runtime.sendMessage({
      op: 'prepare',
      origins: [origin],
      mode: 'selected',
      semanticConsent: false,
      settingsVersion: current.settingsVersion,
    });
  }, origin);
  assert.match(locked.error, /agent to finish/);
  await popup.waitForFunction(() => document.querySelector('#semantic-consent').disabled, null, {
    timeout: 4000,
  });
  assert.equal(await popup.locator('#semantic-consent').isDisabled(), true);
  const prepare = async (id) => {
    const read = await client.call('semantic');
    const target = read.items.find((i) => i.name === (id === 'query' ? 'Name' : 'Submit'));
    assert(target);
    const shot = await client.call('screenshot');
    assert.ok(shot.frame);
    assert(!shot.data);
    assert.equal(shot.revision, read.revision);
    return { id, target, revision: read.revision, frame: shot.frame };
  };
  const apply = (a) => client.call('semanticAction', a);
  const review = (a) => client.call('semanticReview', a);
  const approval = popup.getByRole('button', { name: 'Approve once' });
  const saved = async () => page.locator('[role=status]').innerText();
  const query = await prepare('query');
  assert.equal((await apply(query)).performed, true);
  assert.equal(await page.locator('#name').inputValue(), 'AgentLane fixture');
  await assert.rejects(apply(query));
  await assert.rejects(
    client.call('click', { x: 5, y: 5, frame: query.frame }),
    (e) => e.details?.code === 'CAPABILITY_DENIED',
  );
  // An accessibility-only marker changes no pixels. The executor must recheck
  // the caller's authorized postcondition immediately before mutation.
  await page.evaluate(() => {
    const marker = document.createElement('p');
    marker.id = 'dynamic-marker';
    marker.textContent = 'Stable marker';
    marker.setAttribute('aria-label', 'Pending');
    document.body.prepend(marker);
    globalThis.dynamicEffects = 0;
    document.querySelector('#name').addEventListener('input', () => globalThis.dynamicEffects++);
  });
  const dynamic = { ...(await prepare('query')), expect: { role: 'text', name: 'Completed' } };
  await page.evaluate(() =>
    document.querySelector('#dynamic-marker').setAttribute('aria-label', 'Completed'),
  );
  assert.equal((await apply(dynamic)).performed, false);
  assert.equal(await page.evaluate(() => globalThis.dynamicEffects), 0);
  await assert.rejects(apply(dynamic));
  await page.evaluate(() => document.querySelector('#dynamic-marker').remove());
  const forged = await prepare('submit');
  await assert.rejects(apply(forged), (e) => e.details?.code === 'APPROVAL_REQUIRED');
  const interrupted = await prepare('submit');
  await review(interrupted);
  await approval.waitFor();
  await client.call('semantic');
  await approval.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal((await client.call('status')).surface.review, undefined);
  const denied = await prepare('submit');
  const proposal = await review(denied);
  assert.equal(proposal.state, 'waiting');
  await approval.waitFor();
  await mkdir('artifacts/platform', { recursive: true });
  await popup.setViewportSize({ width: 384, height: 700 });
  await popup.locator('body').screenshot({ path: 'artifacts/platform/decision.png' });
  // Neither a caller-supplied decision nor a forged setup receipt is sufficient.
  await assert.rejects(apply({ ...denied, review: false }));
  await assert.rejects(
    client.call('decideReview', { reviewId: proposal.id, decision: 'approved' }),
  );
  const stale = await popup.evaluate(async (id) => {
    const current = await chrome.runtime.sendMessage({ op: 'status' });
    const owner = current.sessions[0];
    return chrome.runtime.sendMessage({
      op: 'decideReview',
      session: owner.id,
      surfaceId: owner.surfaceId,
      controlEpoch: owner.controlEpoch,
      setupInstance: current.setupVersion.instance,
      reviewId: id,
      decision: 'approved',
    });
  }, randomUUID());
  assert(stale.error);
  await popup.getByRole('button', { name: 'Deny', exact: true }).click();
  await approval.waitFor({ state: 'hidden' });
  await assert.rejects(apply(denied), (e) => e.details?.code === 'APPROVAL_REQUIRED');
  assert.equal(receipts.length, 0);
  const changed = await prepare('submit');
  await review(changed);
  await approval.click();
  await approval.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    const b = document.querySelector('button');
    b.replaceWith(b.cloneNode(true));
  });
  assert.equal((await apply(changed)).performed, false);
  assert.equal(receipts.length, 0);
  const exactCondition = {
    ...(await prepare('submit')),
    expect: { role: 'status', name: 'Saved' },
  };
  await review(exactCondition);
  await approval.click();
  await approval.waitFor({ state: 'hidden' });
  await assert.rejects(
    apply({ ...exactCondition, expect: { role: 'status', name: 'Different' } }),
    (e) => e.details?.code === 'APPROVAL_REQUIRED',
  );
  assert.equal(receipts.length, 0);
  const valid = await prepare('submit');
  const receipt = await review(valid);
  await approval.click();
  await approval.waitFor({ state: 'hidden' });
  const { surface } = await client.call('status');
  assert.equal(surface.review.id, receipt.id);
  assert.equal(surface.review.state, 'approved');
  assert.equal((await apply(valid)).performed, true);
  await page.getByText('Saved', { exact: true }).waitFor();
  assert.equal(await saved(), 'Saved');
  assert.equal(receipts.length, 1);
  await assert.rejects(apply(valid));
  await delay(100);
  assert.equal(receipts.length, 1);
  await popup.getByRole('button', { name: 'Take control' }).click();
  await popup.getByRole('button', { name: 'Hand back to agent' }).waitFor();
  await assert.rejects(client.call('semantic'), (e) => e.details?.code === 'HUMAN_CONTROL');
  await popup.getByRole('button', { name: 'Hand back to agent' }).click();
  await popup.getByRole('button', { name: 'Take control' }).waitFor();
  const finalRead = await client.call('semantic');
  assert.notEqual(finalRead.revision, valid.revision);
  assert(finalRead.items.some((i) => i.name === 'Saved'));
  // Same-document URL changes do not traverse the network filters.
  await page.evaluate(() => history.replaceState(null, '', '/same-origin-private'));
  for (const op of ['semantic', 'screenshot'])
    await assert.rejects(client.call(op), (e) => e.details?.code === 'CAPABILITY_DENIED');
  await page.evaluate(() => history.replaceState(null, '', '/agent'));
  const pending = await prepare('query');
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const stage = lane.stage.bind(lane);
    lane.stage = async (fn) => {
      lane.stage = stage;
      await new Promise((resolve) => {
        globalThis.releaseAction = resolve;
      });
      return stage(fn);
    };
  });
  await page.evaluate(() => {
    globalThis.effects = 0;
    document.querySelector('#name').addEventListener('input', () => globalThis.effects++);
  });
  const blocked = assert.rejects(
    apply(pending),
    (e) => e.details?.code === 'GRANT_REVOKED' && e.details.mayHaveExecuted !== true,
  );
  const stop = performance.now() + 5000;
  while (!(await rig.worker.evaluate(() => !!globalThis.releaseAction))) {
    assert(performance.now() < stop);
    await delay(25);
  }
  grant.revoke();
  await rig.worker.evaluate(() => globalThis.releaseAction());
  await blocked;
  assert.equal(await page.evaluate(() => globalThis.effects), 0);
  await assert.rejects(client.call('semantic'), (e) => e.details?.code === 'GRANT_REVOKED');
  assert((await client.call('close')).closed);
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      receipts: receipts.length,
      unauthorizedEffects: 0,
      deniedReview: true,
      forgedApprovalDenied: true,
      identicalReplacementRefused: true,
      privateEntryFenced: true,
      grantRevoked: true,
      sameOriginPrivatePathDenied: true,
      interruptedReviewRemoved: true,
      revokedWhileWaiting: true,
      dynamicConditionRefused: true,
      changedApprovalConditionRefused: true,
      pixelsReturned: false,
      physicalInput: 'not measured',
    }),
  );
};
try {
  await run();
} finally {
  client?.close();
  await rig?.close();
  await fixture.close();
}
