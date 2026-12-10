import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';

const required = process.argv.includes('--require-convergence');
const staleActions = process.argv.includes('--stale-actions');
const server = createServer((_, reply) => {
  reply.setHeader('Content-Type', 'text/html; charset=utf-8');
  reply.end('<title>Shared setup fixture</title><input aria-label="Draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const client = new Client({ name: 'cross-view-fixture', version: '1' });
let rig;
const take = (page) => page.getByRole('button', { name: 'Take control', exact: true });
const handBack = (page) => page.getByRole('button', { name: 'Hand back to agent', exact: true });

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 14000,
  });
  const first = rig.human2;
  const second = await rig.context.newPage();
  await second.addInitScript(() => {
    if (!globalThis.chrome?.runtime?.sendMessage) return;
    const rawSend = chrome.runtime.sendMessage;
    const probe = {
      holds: {},
      held: {},
      replies: {},
      notifications: 0,
      handbacks: 0,
      staleRenders: 0,
    };
    globalThis.crossViewProbe = probe;
    chrome.runtime.onMessage.addListener((message) => {
      if (message.op === 'stateChanged') probe.notifications++;
    });
    chrome.runtime.sendMessage = async function (message, ...args) {
      const hold = probe.holds[message?.op];
      const result = await rawSend.call(this, message, ...args);
      if (['access', 'release', 'pause'].includes(message?.op)) {
        const previous = probe.replies[message.op]?.count ?? 0;
        probe.replies[message.op] = { count: previous + 1, error: result?.error ?? null };
      }
      if (message?.op === 'resume') {
        probe.handbacks++;
        probe.lastHandbackError = result?.error ?? null;
      }
      if (hold) {
        const gate = Promise.withResolvers();
        probe.held[message.op] = { result, release: gate.resolve };
        await gate.promise;
        probe.held[message.op].released = true;
      }
      return result;
    };
    new MutationObserver(() => {
      if (
        probe.watchForHumanControls &&
        document.querySelector('#session-list')?.textContent.includes('Your turn')
      )
        probe.staleRenders++;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const setupUrl = new URL('setup.html', rig.worker.url()).href;
  await first.goto(setupUrl);
  await first.locator('#origins').fill(origin);
  await first.locator('#consent').check();
  await first.locator('#prepare').click();
  await first.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  const key = join(rig.bridgeState, 'cross-view.json');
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
  const authoritativeControl = () =>
    rig.worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0]?.control);
  await second.goto(setupUrl);
  await take(second).waitFor();

  // Hold the second view's genuine takeover acknowledgement until the first hands back.
  await second.evaluate(() => (globalThis.crossViewProbe.holds.pause = true));
  await take(second).click();
  await second.waitForFunction(
    () => globalThis.crossViewProbe.held.pause?.result?.sessions?.[0]?.control === 'HUMAN_CONTROL',
  );
  await handBack(first).waitFor();
  const seen = await second.evaluate(() => globalThis.crossViewProbe.notifications);
  await handBack(first).click();
  await take(first).waitFor();
  assert.equal(await authoritativeControl(), 'AGENT_CONTROL');
  await second.waitForFunction((seen) => globalThis.crossViewProbe.notifications > seen, seen);
  await second.evaluate(() => {
    const probe = globalThis.crossViewProbe;
    probe.watchForHumanControls = true;
    probe.holds.status = true;
    probe.holds.pause = false;
    probe.held.pause.release();
  });
  await second.waitForFunction(() => Boolean(globalThis.crossViewProbe.held.status));
  const overlap = await second.evaluate(() => {
    const probe = globalThis.crossViewProbe;
    probe.watchForHumanControls = false;
    const staleHumanControls = document
      .querySelector('#session-list')
      .textContent.includes('Your turn');
    probe.holds.status = false;
    probe.held.status.release();
    return { staleHumanControls, staleRenders: probe.staleRenders };
  });
  if (required) assert.deepEqual(overlap, { staleHumanControls: false, staleRenders: 0 });
  await take(second).waitFor();

  // Freeze the second view at one human-control period while the first cycles handback and takeover.
  await take(first).click();
  await handBack(second).waitFor();
  await second.evaluate(() => {
    const probe = globalThis.crossViewProbe;
    delete probe.held.status;
    probe.holds.status = true;
  });
  await page.evaluate(() => (document.title = 'Held setup refresh'));
  await second.waitForFunction(
    () => globalThis.crossViewProbe.held.status?.result?.sessions?.[0]?.control === 'HUMAN_CONTROL',
  );
  await handBack(first).click();
  await take(first).waitFor();
  await take(first).click();
  await handBack(first).waitFor();
  assert.equal(await authoritativeControl(), 'HUMAN_CONTROL');
  await page.evaluate(() => (document.title = 'Fresh human control'));

  await handBack(second).click();
  await second.waitForFunction(() => globalThis.crossViewProbe.handbacks === 1);
  const staleHandbackError = await second.evaluate(
    () => globalThis.crossViewProbe.lastHandbackError,
  );
  const controlAfterStaleHandback = await authoritativeControl();
  if (required) {
    assert.match(staleHandbackError, /Control changed/);
    assert.equal(controlAfterStaleHandback, 'HUMAN_CONTROL');
  }
  await second.evaluate(() => {
    const probe = globalThis.crossViewProbe;
    probe.holds.status = false;
    probe.held.status.release();
  });
  const converged = controlAfterStaleHandback === 'HUMAN_CONTROL' ? handBack(second) : take(second);
  await converged.waitFor();
  if (required) {
    await second.getByText(/Fresh human control.*Your turn/).waitFor();
    await handBack(second).click();
    await take(first).waitFor();
    await take(second).waitFor();
    assert.equal(await authoritativeControl(), 'AGENT_CONTROL');
  }

  let staleActionResults = null;
  if (staleActions) {
    if ((await authoritativeControl()) === 'HUMAN_CONTROL') await handBack(first).click();
    await take(first).waitFor();
    await take(second).waitFor();
    const button = (view, name) => view.getByRole('button', { name, exact: true });
    const observe = (view) => button(view, 'Observe only');
    const interact = (view) => button(view, 'Allow interaction');
    const release = (view) => button(view, 'Release tab to me');
    const freezeSecond = async (title) => {
      await second.evaluate(() => {
        const probe = globalThis.crossViewProbe;
        delete probe.held.status;
        probe.holds.status = true;
      });
      await page.evaluate((title) => (document.title = title), title);
      await second.waitForFunction(
        (title) => globalThis.crossViewProbe.held.status?.result?.sessions?.[0]?.title === title,
        title,
      );
    };
    const thawSecond = () =>
      second.evaluate(() => {
        const probe = globalThis.crossViewProbe;
        probe.holds.status = false;
        probe.held.status.release();
      });
    const clickSecond = async (control, op) => {
      const count = await second.evaluate(
        (op) => globalThis.crossViewProbe.replies[op]?.count ?? 0,
        op,
      );
      await control.click();
      await second.waitForFunction(
        ({ op, count }) => globalThis.crossViewProbe.replies[op]?.count > count,
        {
          op,
          count,
        },
      );
      return second.evaluate((op) => globalThis.crossViewProbe.replies[op].error, op);
    };
    const authoritativeAccess = () =>
      rig.worker.evaluate(() => [...globalThis.benchLane.sessions.values()][0]?.access);

    await observe(first).click();
    await interact(second).waitFor();
    await freezeSecond('Held permission view');
    await interact(first).click();
    await observe(first).waitFor();
    await observe(first).click();
    await interact(first).waitFor();
    const staleGrantError = await clickSecond(interact(second), 'access');
    const accessAfterStaleGrant = await authoritativeAccess();
    const observation = await client.callTool({ name: 'lane_screenshot', arguments: {} });
    assert(!observation.isError, JSON.stringify(observation.structuredContent));
    const { frame } = JSON.parse(observation.content[1].text);
    const input = await client.callTool({
      name: 'lane_click',
      arguments: { frame, x: 20, y: 15 },
    });
    const inputAfterStaleGrant = input.structuredContent?.code ?? 'accepted';
    if (required) {
      assert.match(staleGrantError, /Control changed/);
      assert.equal(accessAfterStaleGrant, 'observe');
      assert.equal(inputAfterStaleGrant, 'CAPABILITY_DENIED');
    }
    await thawSecond();
    if (accessAfterStaleGrant === 'observe') {
      await interact(first).click();
      await observe(first).waitFor();
    }
    await observe(second).waitFor();

    await freezeSecond('Held protective controls');
    await observe(first).click();
    await interact(first).waitFor();
    await interact(first).click();
    await observe(first).waitFor();
    assert.equal(await clickSecond(observe(second), 'access'), null);
    const protectiveAccess = await authoritativeAccess();
    assert.equal(protectiveAccess, 'observe');
    await interact(first).waitFor();
    await interact(first).click();
    await observe(first).waitFor();
    await observe(first).click();
    await interact(first).waitFor();
    assert.equal(await clickSecond(take(second), 'pause'), null);
    const protectiveControl = await authoritativeControl();
    assert.equal(protectiveControl, 'HUMAN_CONTROL');
    await thawSecond();
    await release(second).waitFor();

    await page.locator('input').fill('owned draft survives release');
    await freezeSecond('Held release view');
    await handBack(first).click();
    await take(first).waitFor();
    await take(first).click();
    await handBack(first).waitFor();
    await page.evaluate(() => (document.title = 'Current release view'));
    const staleReleaseError = await clickSecond(release(second), 'release');
    const controlAfterStaleRelease = (await authoritativeControl()) ?? null;
    if (required) {
      assert.match(staleReleaseError, /Control changed/);
      assert.equal(controlAfterStaleRelease, 'HUMAN_CONTROL');
    }
    await thawSecond();
    if (required) {
      await second.getByText(/Current release view.*Your turn/).waitFor();
      assert.equal(await clickSecond(release(second), 'release'), null);
    }
    assert.equal(await authoritativeControl(), undefined);
    assert.equal(await page.locator('input').inputValue(), 'owned draft survives release');
    staleActionResults = {
      staleGrantError,
      accessAfterStaleGrant,
      inputAfterStaleGrant,
      protectiveAccess,
      protectiveControl,
      staleReleaseError,
      controlAfterStaleRelease,
      releasedTabAndDraftPreserved: true,
    };
  }

  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      overlap,
      controlAfterStaleHandback,
      staleHandbackError,
      converged: true,
      freshHandbackValidated: required,
      staleActionResults,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await client.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
