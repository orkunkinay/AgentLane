// Chrome-only deliberate focus changes in a disposable fixture.
// This fixture cannot establish physical keyboard, pointer, clipboard or Space safety.
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createReportOutput } from './report-output.mjs';

const check = (condition, code) => {
  if (!condition) throw Object.assign(Error('Synthetic check failed'), { fixtureCode: code });
};
async function until(predicate) {
  const deadline = performance.now() + 5000;
  do {
    if (await predicate()) return;
    await delay(20);
  } while (performance.now() < deadline);
  throw Error('FIXTURE_CONDITION_TIMEOUT');
}
// This optional phase is limited to the private display with its two
// synthetic owners. No service-worker method or timing is replaced.
async function selectedObservation(rig, flags, surface, report) {
  const row = rig.human2.locator('.session-row').filter({ hasText: 'Takeover owner' });
  await row.getByRole('button', { name: 'Observe only', exact: true }).click();
  await row.getByRole('button', { name: 'Allow interaction', exact: true }).waitFor();
  const result = await rig.worker.evaluate(async (id) => {
    const lane = globalThis.benchLane;
    const s = [...lane.sessions.values()].find((x) => x.surfaceId === id);
    if (!s || s.access !== 'observe' || (await chrome.windows.get(lane.windowId)).focused)
      return false;
    const tab = await chrome.tabs.get(s.tabId);
    if (tab.windowId !== lane.windowId || tab.active !== false) return false;
    return (await chrome.tabs.update(s.tabId, { active: true })).active;
  }, surface);
  check(result, 'PASSIVE_SELECTION_UNCONFIRMED');
  const start = await flags('passive-start');
  check(start.ownedTabSelected && !start.agent && start.usual, 'PASSIVE_FOCUS_UNCONFIRMED');
  const shot = await rig.call('screenshot');
  check(Boolean(shot.data), 'PASSIVE_READ_MISSING');
  await delay(150);
  const end = await flags('passive-end');
  check(
    end.epoch === start.epoch && end.ownedTabSelected && !end.agent && end.usual,
    'PASSIVE_READ_RAISED_WINDOW',
  );
  report.checks.passiveReadKeptFocus = true;
  const denial = await rig.call('click', { frame: shot.frame, x: 100, y: 140 }).then(
    () => false,
    (e) => e.name === 'CAPABILITY_DENIED' && e.refusedBeforeDispatch === true,
  );
  check(denial, 'PASSIVE_INPUT_NOT_DENIED');
  report.checks.passiveInputDenied = true;
  // A second read must not release an image if the simulated human
  // brings this window forward while observation is still in flight.
  const read = rig.call('screenshot').then(
    () => false,
    (e) => e.name === 'FOCUS_ISOLATION_UNSUPPORTED',
  );
  await until(() =>
    rig.worker.evaluate(async (id) => {
      const lane = globalThis.benchLane;
      const s = [...lane.sessions.values()].find((x) => x.surfaceId === id);
      if (!s || s.access !== 'observe' || s.operation?.op !== 'screenshot' || !s.operation.active)
        return false;
      await chrome.windows.update(lane.windowId, { focused: true });
      return true;
    }, surface),
  );
  check(await read, 'PASSIVE_READ_NOT_FENCED');
  const focused = await flags('passive-interrupted');
  check(focused.agent && !focused.usual && focused.focused === 1, 'PASSIVE_INTERRUPTION_UNPROVEN');
  report.checks.pendingReadRefusedOnFocus = true;
}
export async function runTakeoverScope(virtualRig, checkSelectedReads = false) {
  const createRig = virtualRig ?? (await import('./benchmark/rig.mjs')).createRig;
  const output = createReportOutput('takeover-scope', virtualRig ? { root: '/tmp' } : undefined);
  const effects = { owner: 0, peer: 0, unexpected: 0 };
  const report = {
    schema: 1,
    success: false,
    stage: 'setup',
    mode: virtualRig ? 'private-xvfb' : 'headless',
    flags: [],
    checks: {},
    effects,
    failures: [],
    physicalKeyboard: null,
    physicalPointer: null,
    clipboard: null,
    spaces: null,
    limitations: [
      'Chrome window flags and actual MCP requests only. No physical desktop evidence.',
      'One synthetic two-owner trial with explicit popup takeover and handback. No replay or inference.',
      'Deliberate Chrome focus changes occur only inside the rig-owned disposable profile.',
    ],
  };
  let rig, peer, flags, ownerPage, peerTarget, responseWindow, heldSurface;
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://fixture').pathname;
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'POST') {
      const key =
        path === '/record-owner' ? 'owner' : path === '/record-peer' ? 'peer' : 'unexpected';
      effects[key]++;
      response.writeHead(204).end();
      return;
    }
    if (request.method !== 'GET') effects.unexpected++;
    const owner = path === '/agent';
    const agent = owner || path === '/peer';
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(
      '<!doctype html><title>' +
        (owner ? 'Takeover owner' : agent ? 'Independent peer' : 'Human draft') +
        '</title>' +
        (agent
          ? '<h1>Synthetic sample</h1><button style="position:absolute;left:40px;top:120px;width:180px;height:50px">Record sample</button><p role="status"></p><script>globalThis.received={mousedown:0,mouseup:0,click:0}; for (const event of Object.keys(received))document.addEventListener(event,()=>received[event]++);document.querySelector("button").onclick=async()=>{await fetch("/record-' +
            (owner ? 'owner' : 'peer') +
            '",{method:"POST"});document.querySelector("[role=status]").textContent="Sample recorded"}</script>'
          : '<h1>Synthetic human activity</h1><input aria-label="Draft" value="unchanged synthetic draft">'),
    );
  });
  output.write(report);
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, {
      backend: 'agentlane',
      skipOpen: true,
      headed: false,
      timeout: 15000,
      resourceMode: 'conserve',
    });
    report.browser = rig.metadata.browserVersion.product;
    flags = async (phase) => {
      const value = await rig.worker.evaluate(async (human) => {
        const lane = globalThis.benchLane;
        const windows = await chrome.windows.getAll();
        const active = await chrome.tabs.query({ active: true, windowId: lane.windowId });
        return {
          workspaceStartSelected:
            active.length === 1 && active[0].url === chrome.runtime.getURL('anchor.html'),
          ownedTabSelected:
            active.length === 1 &&
            [...lane.sessions.values()].some((s) => s.tabId === active[0].id),
          agent: windows.find((w) => w.id === lane.windowId)?.focused,
          usual: windows.find((w) => w.id === human)?.focused,
          focused: windows.filter((w) => w.focused).length,
          epoch: lane.focusEpoch,
        };
      }, rig.metadata.humanWindow);
      report.flags.push({ phase, ...value });
      return value;
    };
    report.stage = 'consent';
    const popup = rig.human2;
    await popup.goto(new URL('setup.html', rig.worker.url()).href);
    await popup.locator('#origins').fill(origin);
    await popup.locator('#consent').check();
    await popup.locator('#prepare').click();
    await popup.locator('#access-consent').waitFor({ state: 'hidden' });
    report.stage = 'open-owners';
    await rig.call('open', { url: origin + '/agent' });
    ownerPage = await rig.ready();
    await rig.call('screenshot');
    peer = new Client({ name: 'takeover-scope-peer', version: '1' });
    await peer.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        env: {
          ...process.env,
          AGENTLANE_STATE_DIR: rig.bridgeState,
          AGENTLANE_RESOURCE_MODE: 'conserve',
        },
        stderr: 'pipe',
      }),
    );
    const callPeer = async (op, args = {}, refusal) => {
      const reply = await peer.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
        timeout: 15000,
      });
      if (refusal) {
        check(reply.isError === true, 'EXPECTED_PEER_REFUSAL');
        check(reply.structuredContent?.code === refusal, 'WRONG_REFUSAL_CLASS');
        check(reply.structuredContent?.mayHaveExecuted === false, 'REFUSAL_UNCERTAIN');
        return;
      }
      check(!reply.isError, 'PEER_OPERATION_REFUSED');
      return op === 'screenshot'
        ? JSON.parse(reply.content[1].text)
        : JSON.parse(reply.content[0].text);
    };
    await callPeer('open', { url: origin + '/peer' });
    // Select only the private fixture's exact loopback URL.
    await until(() => {
      peerTarget = rig.context.pages().find((p) => p.url() === origin + '/peer');
      return Boolean(peerTarget);
    });
    await peerTarget.waitForLoadState('load');
    const before = await rig.call('open', { action: 'status' });
    const peerBefore = await callPeer('open', { action: 'status' });
    check(
      before.surface?.id && peerBefore.surface?.id && before.surface.id !== peerBefore.surface.id,
      'OWNERS_NOT_INDEPENDENT',
    );
    heldSurface = before.surface.id;
    report.checks.independentOwners = true;
    report.stage = 'held';
    const row = popup.locator('.session-row').filter({ hasText: 'Takeover owner' });
    await row.getByRole('button', { name: 'Take control', exact: true }).click();
    await row.getByRole('button', { name: 'Open this tab', exact: true }).waitFor();
    check(
      (await rig.call('open', { action: 'status' })).surface.control === 'HUMAN_CONTROL',
      'OWNER_NOT_HELD',
    );
    // Peer read remains available while the held tab has not been opened.
    const old = await callPeer('screenshot', { guardPoint: { x: 100, y: 140 } });
    report.checks.peerProgressWhileHeld = true;
    const warning = row.locator('.focus-warning');
    check(await warning.isVisible(), 'PRIOR_WARNING_MISSING');
    check(
      await warning.evaluate(
        (node) =>
          node.nextElementSibling?.textContent === 'Open this tab' &&
          document.getElementById(node.nextElementSibling.getAttribute('aria-describedby')) ===
            node,
      ),
      'WARNING_NOT_BEFORE_FOCUS_ACTION',
    );
    report.checks.priorWarning = true;
    await flags('held');
    const focusEpoch = await rig.worker.evaluate(() => globalThis.benchLane.focusEpoch);
    await row.getByRole('button', { name: 'Open this tab', exact: true }).click();
    await until(() =>
      rig.worker.evaluate(async () => {
        const lane = globalThis.benchLane;
        return (await chrome.windows.get(lane.windowId)).focused;
      }),
    );
    await until(() =>
      rig.worker.evaluate((epoch) => globalThis.benchLane.focusEpoch > epoch, focusEpoch),
    );
    report.stage = 'focused';
    await flags('opened');
    await callPeer('screenshot', {}, 'FOCUS_ISOLATION_UNSUPPORTED');
    await callPeer('click', { frame: old.frame, x: 100, y: 140 }, 'FOCUS_ISOLATION_UNSUPPORTED');
    check(effects.peer === 0 && effects.owner === 0, 'FOCUSED_INPUT_EFFECT');
    report.checks.peerBlockedWhileWindowFocused = true;
    const focusedPeer = await callPeer('open', { action: 'status' });
    check(focusedPeer.surface.control === 'AGENT_CONTROL', 'PEER_CONTROL_CHANGED');
    report.stage = 'return-focus';
    // Simulated human returns to the fixture-owned usual window, then explicitly hands back.
    await rig.worker.evaluate(
      (id) => chrome.windows.update(id, { focused: true }),
      rig.metadata.humanWindow,
    );
    try {
      await until(() =>
        rig.worker.evaluate(async (human) => {
          const windows = await chrome.windows.getAll();
          return (
            windows.find((w) => w.id === human)?.focused === true &&
            windows.find((w) => w.id === globalThis.benchLane.windowId)?.focused === false
          );
        }, rig.metadata.humanWindow),
      );
    } catch {
      const final = await flags('return-timeout');
      check(final.focused !== 2, 'SIMULTANEOUS_FOCUS_REPORTED');
      throw Error('Focus did not return');
    }
    responseWindow = await flags('returned');
    report.stage = 'handback';
    check(
      responseWindow.ownedTabSelected && !responseWindow.workspaceStartSelected,
      'HELD_SELECTION_UNPROVEN',
    );
    const handback = row.getByRole('button', { name: 'Hand back to agent', exact: true });
    check(
      await handback.evaluate((button) => {
        const warning = document.getElementById(button.getAttribute('aria-describedby'));
        return (
          warning?.classList.contains('return-warning') &&
          warning.textContent.includes('AgentLane start page') &&
          warning.getClientRects().length > 0
        );
      }),
      'SELECTION_DISCLOSURE_MISSING',
    );
    report.checks.returnSelectionDisclosed = true;
    await handback.click();
    await until(
      async () =>
        (await rig.call('open', { action: 'status' })).surface.control === 'AGENT_CONTROL',
    );
    const handed = await flags('handed-back');
    check(
      handed.workspaceStartSelected &&
        !handed.ownedTabSelected &&
        handed.usual &&
        !handed.agent &&
        responseWindow.epoch === handed.epoch,
      'RETURN_NOT_IN_BACKGROUND',
    );
    report.checks.verifiedBackgroundHandback = true;
    report.stage = 'stale-frame';
    await callPeer('click', { frame: old.frame, x: 100, y: 140 }, 'OBSERVATION_REQUIRED');
    check(effects.peer === 0 && effects.owner === 0, 'STALE_INPUT_EFFECT');
    report.checks.stalePeerFrameRefused = true;
    report.stage = 'peer-capture';
    const freshPeer = await callPeer('screenshot', { guardPoint: { x: 100, y: 140 } });
    report.stage = 'peer-click';
    await callPeer('click', { frame: freshPeer.frame, x: 100, y: 140 });
    report.stage = 'peer-marker';
    await peerTarget.getByRole('status').filter({ hasText: 'Sample recorded' }).waitFor();
    report.stage = 'owner-capture';
    const freshOwner = await rig.call('screenshot', { guardPoint: { x: 100, y: 140 } });
    report.stage = 'owner-click';
    await rig.call('click', { frame: freshOwner.frame, x: 100, y: 140 });
    report.stage = 'owner-marker';
    await ownerPage.getByRole('status').filter({ hasText: 'Sample recorded' }).waitFor();
    report.stage = 'confirm';
    check(
      effects.peer === 1 && effects.owner === 1 && effects.unexpected === 0,
      'EFFECT_COUNT_MISMATCH',
    );
    const after = await rig.call('open', { action: 'status' });
    const peerAfter = await callPeer('open', { action: 'status' });
    check(
      after.surface.id === before.surface.id && peerAfter.surface.id === peerBefore.surface.id,
      'OWNERSHIP_CHANGED',
    );
    check(
      after.surface.control === 'AGENT_CONTROL' && peerAfter.surface.control === 'AGENT_CONTROL',
      'CONTROL_NOT_RETURNED',
    );
    check(
      (await rig.human.locator('input').inputValue()) === 'unchanged synthetic draft',
      'HUMAN_DRAFT_CHANGED',
    );
    report.checks.explicitHandbackAndFreshObservationRecovered = true;
    report.checks.ownershipPreserved = true;
    report.checks.humanDraftUnchanged = true;
    report.stage = 'complete';
  } catch (error) {
    // No exception strings, browser content, identifiers or unrecognized names.
    const code =
      typeof error.fixtureCode === 'string' && /^[A-Z_]+$/.test(error.fixtureCode)
        ? error.fixtureCode
        : 'FIXTURE_CHECK_FAILED';
    const broker = [
      'OBSERVATION_REQUIRED',
      'FOCUS_ISOLATION_UNSUPPORTED',
      'BACKGROUND_TAB_REQUIRED',
      'RENDERER_TIMEOUT',
      'OPERATION_OUTCOME_UNKNOWN',
      'SESSION_RECOVERY_REQUIRED',
      'HUMAN_CONTROL',
      'RESOURCE_BUSY',
      'CAPABILITY_DENIED',
      'OPERATION_FAILED',
    ].find((name) => name === error.name);
    report.failures.push({
      stage: report.stage,
      code,
      broker,
      ...(error.interruptedFocus ? { interruptedFocus: true } : {}),
      ...(broker ? { refusedBeforeDispatch: error.refusedBeforeDispatch === true } : {}),
    });
  } finally {
    if (responseWindow) {
      try {
        await delay(120);
        const end = await flags('settled');
        report.input = await Promise.all(
          [ownerPage, peerTarget].map((page) =>
            page.evaluate(() => ({
              active: document.visibilityState === 'visible',
              press: globalThis.received.mousedown,
              release: globalThis.received.mouseup,
              click: globalThis.received.click,
            })),
          ),
        );
        if (report.checks.verifiedBackgroundHandback && !end.workspaceStartSelected)
          report.failures.push({ stage: 'confirm', code: 'WORKSPACE_SELECTION_CHANGED' });
        if (end.epoch !== responseWindow.epoch || end.agent || !end.usual)
          report.failures.push({ stage: 'confirm', code: 'UNEXPECTED_FOCUS' });
        if (report.input.some((v) => v.press !== 1 || v.release !== 1 || v.click !== 1))
          report.failures.push({ stage: 'confirm', code: 'UNPAIRED_OR_MISSING_INPUT' });
      } catch {
        report.failures.push({ stage: 'confirm', code: 'FINAL_STATE_UNAVAILABLE' });
      }
    }
    if (
      virtualRig &&
      checkSelectedReads &&
      report.checks.humanDraftUnchanged &&
      !report.failures.length
    ) {
      report.stage = 'passive-read';
      try {
        await selectedObservation(rig, flags, heldSurface, report);
        report.stage = 'complete';
      } catch (error) {
        report.failures.push({
          stage: 'passive-read',
          code: /^PASSIVE_[A-Z_]+$/.test(error.fixtureCode)
            ? error.fixtureCode
            : 'PASSIVE_CHECK_FAILED',
        });
      }
    }
    try {
      await peer?.close();
    } catch {
      report.failures.push({ stage: 'peer-cleanup', code: 'CLEANUP_FAILED' });
    }
    try {
      await rig?.close();
    } catch {
      report.failures.push({ stage: 'rig-cleanup', code: 'CLEANUP_FAILED' });
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    if (
      report.checks.humanDraftUnchanged &&
      (effects.peer !== 1 || effects.owner !== 1 || effects.unexpected !== 0)
    )
      report.failures.push({ stage: 'cleanup', code: 'LATE_EFFECT' });
    report.success = report.checks.humanDraftUnchanged === true && report.failures.length === 0;
    output.write(report);
  }
  console.log(JSON.stringify(report));
  if (!report.success) process.exitCode = 1;
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2) throw Error('This fixed fixture accepts no command-line options');
  await runTakeoverScope();
}
