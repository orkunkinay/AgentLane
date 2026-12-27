// A scoped client has no durable resume key. Its human-controlled target
// must stay available to the person when that one-use connection disappears.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const duringReceipt = process.argv.includes('--during-receipt');
const focused = process.argv.includes('--focused');
const selected = process.argv.includes('--selected');
const automatic = focused || selected;
const closeHeld = process.argv.includes('--close');
assert(
  [focused, selected, duringReceipt].filter(Boolean).length <= 1,
  'Choose one disconnect path',
);
assert(!closeHeld || !automatic, 'Close is for an acknowledged handoff');
const restart = process.argv.includes('--restart');
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<title>Review</title><input aria-label="Note"><button>Save</button>');
});
const message = (page, payload) => page.evaluate((m) => chrome.runtime.sendMessage(m), payload);
const status = (page) => message(page, { op: 'status' });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const savedDraft = (page) => page.locator('input').inputValue();
let rig, sdk, departed;
const leave = () => (closeHeld ? sdk.close() : sdk.revoke());
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 15000 });
  process.env.AGENTLANE_STATE_DIR = rig.bridgeState;
  const popup = rig.human2;
  await popup.goto(new URL('setup.html', rig.worker.url()).href);
  await popup.locator('#origins').fill(origin);
  await popup.locator('#consent').check();
  await popup.locator('#prepare').click();
  await popup.locator('#access-consent').waitFor({ state: 'hidden' });
  await popup.reload();
  await popup.locator('#browser-settings > summary').click();
  await popup.locator('#sdk-access > summary').click();
  await popup.locator('#semantic-consent').check();
  await popup.locator('#prepare').click();
  await button(popup, 'Websites saved').waitFor();
  const { connectChrome, chromeEnvironment } = await import('../src/platform/index.js');
  sdk = await connectChrome({
    environment: await chromeEnvironment(),
    policy: {
      tenant: 'fixture',
      user: 'operator',
      agent: 'review',
      objective: 'check',
      readRoles: ['button'],
      origin,
      urls: [origin + '/agent'],
      expiresAt: Date.now() + 120000,
      actions: [{ id: 'save', mode: 'click', role: 'button', name: 'Save', approval: 'routine' }],
    },
    onEvent(event) {
      if (duringReceipt && event.event === 'operation.end' && event.operation === 'handoff')
        departed = leave();
    },
  });
  await sdk.open();
  const tab = await rig.ready();
  const before = (await status(popup)).sessions[0];
  assert.equal(before.control, 'AGENT_CONTROL');
  let receipt;
  if (focused) {
    // Simulate the operator in the private headless profile. Closing the
    // tab automatically must respect the same focus guard as lane_close.
    const lane = await rig.worker.evaluate(
      (id) => chrome.windows.update(id, { focused: true }),
      rig.metadata.windowId,
    );
    assert(lane.focused);
  } else if (selected) {
    await rig.worker.evaluate(async () => {
      const [owner] = globalThis.benchLane.sessions.values();
      await chrome.tabs.update(owner.tabId, { active: true });
    });
  } else {
    receipt = await sdk.handoff();
    assert.deepEqual(receipt, { state: 'human' });
  }
  if (!duringReceipt) {
    if (!automatic) await button(popup, 'Hand back to agent').waitFor();
    await tab.locator('input').fill('unsaved draft');
    if (selected) {
      const snapshot = await rig.worker.evaluate(async () => {
        const lane = globalThis.benchLane;
        const [owner] = lane.sessions.values();
        const tab = await chrome.tabs.get(owner.tabId);
        const window = await chrome.windows.get(lane.windowId);
        return { active: tab.active, focused: window.focused };
      });
      assert.deepEqual(snapshot, { active: true, focused: false });
    }
    departed = leave();
  }
  assert(departed);
  await departed;
  await popup.waitForFunction(
    async (epoch) => {
      const state = await chrome.runtime.sendMessage({ op: 'status' });
      return state?.activeSessions === 0 || state?.sessions[0]?.controlEpoch >= epoch;
    },
    before.controlEpoch + (automatic ? 1 : 2),
  );
  assert(!tab.isClosed(), 'Automatic cleanup closed the held tab');
  if (duringReceipt) await tab.locator('input').fill('unsaved draft');
  try {
    await button(popup, 'Release tab to me').waitFor({ timeout: 5000 });
  } catch (error) {
    const session = (await status(popup)).sessions[0];
    console.log(
      JSON.stringify({ focused, control: session?.control, releaseOnly: session?.releaseOnly }),
    );
    throw error;
  }
  const after = await status(popup);
  const row = after.sessions[0];
  assert.equal(row.surfaceId, before.surfaceId);
  assert.equal(row.control, 'HUMAN_CONTROL');
  assert.equal(after.accessStopped, false);
  const handbackVisible = await button(popup, 'Hand back to agent').isVisible();
  const attempt = await message(popup, {
    op: 'resume',
    session: row.id,
    surfaceId: row.surfaceId,
    controlEpoch: row.controlEpoch,
    setupInstance: after.setupVersion.instance,
  });
  console.log(
    JSON.stringify({
      duringReceipt,
      focused,
      selected,
      closeHeld,
      receipt: receipt?.state,
      handbackVisible,
      releaseOnly: row.releaseOnly,
      resumeRefused: Boolean(attempt.error),
      control: (await status(popup)).sessions[0]?.control,
    }),
  );
  assert(row.releaseOnly && !handbackVisible && attempt.error);
  if (restart) {
    const page = await rig.context.newPage();
    await page.goto('chrome://serviceworker-internals');
    await page
      .locator('.serviceworker-registration')
      .filter({ hasText: new URL(rig.worker.url()).host })
      .getByRole('button', { name: 'Stop', exact: true })
      .click();
    await popup.reload();
    await button(popup, 'Release tab to me').waitFor();
    const renewed = await status(popup);
    assert.notEqual(renewed.setupVersion.instance, after.setupVersion.instance);
    assert.equal(renewed.accessStopped, false);
    assert.equal(renewed.sessions[0].surfaceId, before.surfaceId);
    assert(renewed.sessions[0].releaseOnly);
    await page.close();
  }
  await button(popup, 'Release tab to me').click();
  await popup.waitForFunction(
    async () => (await chrome.runtime.sendMessage({ op: 'status' })).activeSessions === 0,
  );
  assert.equal(await savedDraft(tab), 'unsaved draft');
  console.log(JSON.stringify({ restart, released: true, draftPreserved: true }));
} finally {
  await sdk?.close().catch(() => {});
  await rig?.close();
  server.close();
}
