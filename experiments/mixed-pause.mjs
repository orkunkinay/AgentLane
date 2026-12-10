import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { ControlRegistry } from '../src/control-registry.js';
import { attentionControl } from '../src/attention-control.js';
import { createRig } from './benchmark/rig.mjs';

const root = await mkdtemp(join(tmpdir(), 'agentlane-adapter-pause-'));
const events = new EventEmitter();
const holdNavigation = process.argv.includes('--in-flight');
const probeStop = process.argv.includes('--stop-primitive');
const probeTakeover = process.argv.includes('--takeover-pending');
assert(!probeTakeover || (holdNavigation && !probeStop));
const trackResource = probeStop || process.argv.includes('--observe-owned-fetch');
assert(!trackResource || holdNavigation);
const isolateOwner = holdNavigation || process.argv.includes('--owner-cancel');
const control = join(root, 'control');
const registry = isolateOwner ? new ControlRegistry(control, true) : null;
const commits = [];
let held, heldClosedAt, unrelated, unrelatedClosedAt;
const fixture = createServer((req, res) => {
  if (req.url === '/held-resource') {
    unrelated = res;
    res.once('close', () => {
      unrelatedClosedAt = performance.now();
    });
    events.emit('resource-started');
    return;
  }
  if (req.url === '/held-navigation') {
    held = res;
    res.once('close', () => {
      heldClosedAt = performance.now();
      events.emit('held-request-closed', heldClosedAt);
    });
    events.emit('navigation-started');
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/commit/')) {
    commits.push(req.url.slice('/commit'.length));
    events.emit('commit');
    res.end('saved');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><style>button{position:absolute;left:20px;top:80px;width:150px;height:40px}</style>
    <input aria-label="synthetic"><button onclick="fetch('/commit'+location.pathname,{method:'POST',keepalive:true})">Save</button>`);
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixture.address().port}`;
const directory = join(root, 'workspace');
const workspace = new Workspace(directory, [{ name: 'task', body: 'before' }]);
const clients = [];
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 30000 });
  await rig.call('close');
  await rig.human2.locator('input').fill('human fixture');
  async function connect(adapter, config, label = adapter) {
    const file = join(root, label + '.json');
    const prior = new Set(registry?.list().map(({ id }) => id));
    await writeFile(file, JSON.stringify({ [adapter]: config, ...(registry ? { control } : {}) }), {
      mode: 0o600,
    });
    const client = new Client({ name: label + '-fixture', version: '1' });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/runtime-mcp.js', file],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
      }),
    );
    return {
      id: registry?.list().find((entry) => entry.adapters === adapter && !prior.has(entry.id))?.id,
      client,
      call: (intent, args = {}) =>
        client.callTool({
          name: 'runtime_execute',
          arguments: { adapter, intent, arguments: args },
        }),
    };
  }
  const [primary, { call: staged }] = await Promise.all([
    connect('browser', true),
    connect('workspace', directory),
  ]);
  const { call: browser } = primary;
  const checked = async (answer) => {
    const value = await answer;
    assert.ok(!value.isError, value.content[0]?.text);
    return value;
  };
  const opened = await checked(browser('open', { url: origin + '/agent' }));
  const frame = async (call = browser) =>
    JSON.parse((await checked(call('observe'))).content[1].text).frame;
  const point = (frame) => browser('point', { frame, x: 90, y: 99 });
  const edit = () => staged('edit', { name: 'task', version: 1, body: 'after' });
  const priorFrame = await frame();

  const pauseAt = performance.now();
  assert.equal(attentionControl('pause', rig.bridgeState), true);
  const refused = await Promise.all([point(priorFrame), edit()]);
  for (const response of refused) {
    assert.ok(response.isError);
    assert.match(response.content[0].text, /suspended/i);
  }
  const twoRefusalsMs = performance.now() - pauseAt;
  assert.deepEqual(commits, []);
  assert.deepEqual({ ...workspace.read('task') }, { body: 'before', version: 1 });
  await checked(staged('observe', { name: 'task' }));

  const resumeAt = performance.now();
  assert.equal(attentionControl('resume', rig.bridgeState), false);
  const observedCommit = once(events, 'commit', { signal: AbortSignal.timeout(10000) });
  await Promise.all([checked(frame().then(point)), checked(edit()), observedCommit]);
  const resumedEffectsMs = performance.now() - resumeAt;
  assert.deepEqual({ ...workspace.read('task') }, { body: 'after', version: 2 });
  assert.deepEqual(commits, ['/agent']);
  assert.equal(await rig.human2.locator('input').inputValue(), 'human fixture');
  const before = JSON.parse(opened.content[0].text);
  const after = JSON.parse((await checked(browser('open', { action: 'status' }))).content[0].text);
  assert.ok(after.surface?.id);
  assert.equal(after.surface.id, before.id);

  let ownerCancellation;
  let interruptedAck;
  let inFlight;
  if (registry) {
    const peer = await connect('browser', true, 'browser-peer');
    const peerOpened = JSON.parse(
      (await checked(peer.call('open', { url: origin + '/peer' }))).content[0].text,
    );
    assert.ok(primary.id && peer.id);
    assert.notEqual(primary.id, peer.id);
    assert.notEqual(before.id, peerOpened.id);
    const cancelledFrame = await frame();
    const peerFrame = await frame(peer.call);
    let navigation, disconnected;
    if (holdNavigation) {
      const requested = once(events, 'navigation-started', { signal: AbortSignal.timeout(10000) });
      disconnected = once(events, 'runtime-disconnected', { signal: AbortSignal.timeout(10000) });
      primary.client.onclose = () => events.emit('runtime-disconnected', performance.now());
      if (trackResource) {
        const background = once(events, 'resource-started', { signal: AbortSignal.timeout(10000) });
        await (await rig.ready()).evaluate(() => void fetch('/held-resource').catch(() => {}));
        await background;
      }
      navigation = browser('navigate', { url: origin + '/held-navigation' }).then(
        (result) => ({ accepted: !result.isError }),
        () => ({ accepted: false }),
      );
      await requested;
      // Cancel just after a confirmed heartbeat so the baseline wait is reproducible.
      const lastSeen = () => registry.list().find(({ id }) => id === primary.id)?.seen;
      const present = lastSeen();
      const heartbeatDeadline = performance.now() + 4000;
      while (lastSeen() === present && performance.now() < heartbeatDeadline) await delay(10);
      assert.notEqual(lastSeen(), present, 'Expected an independent runtime heartbeat');
    }
    const cancelAt = performance.now();
    registry.set(primary.id, 'cancelled');
    const peerCommit = once(events, 'commit', { signal: AbortSignal.timeout(10000) });
    const [stopped] = await Promise.all([
      point(cancelledFrame).catch((error) => {
        assert.match(error.message, /Connection closed|Not connected/i);
        return { transportClosed: true };
      }),
      checked(peer.call('point', { frame: peerFrame, x: 90, y: 99 })),
      checked(staged('edit', { name: 'task', version: 2, body: 'peer continued' })),
      peerCommit,
    ]);
    if (!stopped.transportClosed) {
      assert.ok(stopped.isError);
      assert.match(stopped.content[0].text, /dispatch suspended by operator/i);
    }
    assert.deepEqual(commits, ['/agent', '/peer']);
    assert.deepEqual({ ...workspace.read('task') }, { body: 'peer continued', version: 3 });
    const peerStatus = JSON.parse(
      (await checked(peer.call('open', { action: 'status' }))).content[0].text,
    );
    assert.equal(peerStatus.surface?.id, peerOpened.id);
    assert.equal(registry.list().find(({ id }) => id === peer.id).control, 'enabled');
    assert.equal(await rig.human2.locator('input').inputValue(), 'human fixture');
    ownerCancellation = {
      refused: 1,
      peerEffects: 2,
      elapsedMs: Math.round(performance.now() - cancelAt),
    };
    if (navigation) {
      const [[closedAt], outcome] = await Promise.all([disconnected, navigation]);
      assert.equal(outcome.accepted, false);
      const observationStarted = performance.now();
      let takeover, stop;
      if (probeTakeover) {
        let released = false;
        const timer = setTimeout(() => {
          released = true;
          if (!held.destroyed && !held.writableEnded)
            held
              .writeHead(200, { 'content-type': 'text/html' })
              .end('<p>delayed fixture response</p>');
        }, 500);
        try {
          const result = await rig.worker.evaluate(async (surface) => {
            const lane = globalThis.benchLane;
            const owner = [...lane.sessions.values()].find((entry) => entry.surfaceId === surface);
            return await lane.pause(owner.session);
          }, before.id);
          clearTimeout(timer);
          takeover = {
            ...result,
            beforeResponse: !released,
            ms: Math.round(performance.now() - observationStarted),
          };
          assert.equal(result.control, 'HUMAN_CONTROL');
          assert.equal(result.mayHaveExecuted, true);
          assert.equal(takeover.beforeResponse, true);
          takeover.requestOpenAtTakeover = heldClosedAt === undefined;
          assert.equal(takeover.requestOpenAtTakeover, true);
          takeover.humanNavigationSucceeded = await rig.worker.evaluate(
            async ({ surface, url }) => {
              const lane = globalThis.benchLane;
              const owner = [...lane.sessions.values()].find(
                (entry) => entry.surfaceId === surface,
              );
              await chrome.tabs.update(owner.tabId, { url });
              const deadline = performance.now() + 3500;
              while (performance.now() < deadline) {
                if ((await chrome.tabs.get(owner.tabId)).url === url) return true;
                await new Promise((resolve) => setTimeout(resolve, 10));
              }
              return false;
            },
            { surface: before.id, url: origin + '/human-takeover' },
          );
          assert.equal(takeover.humanNavigationSucceeded, true);
        } finally {
          clearTimeout(timer);
        }
      }
      if (probeStop) {
        assert.equal(unrelatedClosedAt, undefined);
        stop = await rig.worker.evaluate(
          async ({ surface, url }) => {
            const lane = globalThis.benchLane;
            const owner = [...lane.sessions.values()].find((entry) => entry.surfaceId === surface);
            const tab = await chrome.tabs.get(owner.tabId);
            const win = await chrome.windows.get(tab.windowId);
            if (tab.windowId !== lane.windowId || win.focused || tab.pendingUrl !== url)
              throw Error('The expected background navigation is not pending on the owned tab.');
            await chrome.debugger.sendCommand({ tabId: tab.id }, 'Page.stopLoading');
            return {
              pendingUrlMatched: true,
              surfacePreserved: Boolean(await chrome.tabs.get(tab.id)),
            };
          },
          { surface: before.id, url: origin + '/held-navigation' },
        );
      }
      if (heldClosedAt === undefined) {
        try {
          await once(events, 'held-request-closed', { signal: AbortSignal.timeout(1000) });
        } catch (error) {
          if (error.name !== 'AbortError') throw error;
        }
      }
      if (stop) await delay(100);
      const unrelatedResourceClosed = unrelatedClosedAt !== undefined;
      if (trackResource && !unrelatedResourceClosed) unrelated.end('fixture finished');
      inFlight = {
        ...(stop ? { stop } : {}),
        ...(takeover ? { takeover } : {}),
        ...(trackResource ? { unrelatedResourceClosed } : {}),
        runtimeDisconnectMs: Math.round(closedAt - cancelAt),
        browserRequestClosedAtDisconnect: heldClosedAt !== undefined && heldClosedAt <= closedAt,
        browserRequestCloseMs:
          heldClosedAt === undefined ? null : Math.round(heldClosedAt - cancelAt),
        observationAfterDisconnectMs: Math.round(performance.now() - observationStarted),
      };
      assert.equal(await rig.human2.locator('input').inputValue(), 'human fixture');
      if (heldClosedAt === undefined) held.destroy();
    }

    // Keep the real browser operation and effect, then lose its acknowledgement at the bridge.
    await rig.worker.evaluate(() => {
      const lane = globalThis.benchLane;
      const original = lane.run;
      lane.run = async function (message) {
        const result = await original.call(this, message);
        if (message.op !== 'click') return result;
        lane.run = original;
        const messageText = 'Fixture acknowledgement lost after dispatch.';
        throw Object.assign(Error(messageText), {
          details: {
            code: 'OPERATION_OUTCOME_UNKNOWN',
            message: messageText,
            mayHaveExecuted: true,
            retrySafe: false,
          },
        });
      };
    });
    const independentCommit = once(events, 'commit', { signal: AbortSignal.timeout(10000) });
    const [uncertain] = await Promise.all([
      frame(peer.call).then((frame) => peer.call('point', { frame, x: 90, y: 99 })),
      independentCommit,
    ]);
    assert.ok(uncertain.isError);
    assert.equal(uncertain.structuredContent.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(uncertain.structuredContent.retrySafe, false);
    assert.deepEqual(commits, ['/agent', '/peer', '/peer']);
    interruptedAck = registry.history(peer.id).find((row) => row.intent === 'point')?.outcome;
    assert.equal(interruptedAck, 'unknown', 'Operator history must preserve an ambiguous effect');
    await checked(peer.call('close'));
  } else await checked(browser('close'));
  console.log(
    JSON.stringify({
      clients: clients.length,
      pausedRefusals: refused.length,
      pausedEffects: 0,
      resumedEffects: 2,
      twoRefusalsMs: Math.round(twoRefusalsMs),
      resumedEffectsMs: Math.round(resumedEffectsMs),
      sameSurface: true,
      syntheticHumanFieldPreserved: true,
      ownerCancellation,
      interruptedAck,
      inFlight,
    }),
  );
} finally {
  held?.destroy();
  unrelated?.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  registry?.close();
  workspace.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
  await rm(root, { recursive: true, force: true });
}
