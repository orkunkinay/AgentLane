// Fixed read-only MCP workload in disposable headless Chrome. Importing this
// module launches no browser/server. Reports contain no browser capabilities.
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { createReportOutput, gitText } from './report-output.mjs';

const workload = Object.freeze({
  clients: 2,
  screenshotAttempts: 32,
  serial: true,
  resourceMode: 'conserve',
  headless: true,
  inputOperations: 0,
  warmups: 0,
  retries: 0,
});
const rounded = (value) => Math.round(value * 1000) / 1000;
function distribution(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const percentile = (p) =>
    sorted.length ? rounded(sorted[Math.ceil(sorted.length * p) - 1]) : null;
  return { count: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}
function errorMetadata(error) {
  const value = error?.code ?? error?.details?.code ?? error?.name;
  const code =
    typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(value)
      ? value
      : value === 'AbortError'
        ? 'OPERATION_CANCELLED'
        : value === 'TimeoutError'
          ? 'REQUEST_TIMEOUT'
          : 'FIXTURE_FAILED';
  return { code };
}
function invalid(code) {
  return Object.assign(Error('Synthetic fixture validation failed'), { code });
}

export async function runVisualReadBurst() {
  const output = createReportOutput('visual-read-burst');
  const report = {
    schema: 1,
    revision: gitText(['rev-parse', 'HEAD']),
    recorded: new Date().toISOString(),
    workload,
    success: false,
    stage: 'setup',
    attempts: 0,
    successfulScreenshots: 0,
    durationsMs: [],
    successesMs: [],
    failures: [],
    physicalInput: null,
    clipboard: null,
    limitations: [
      'Single fixed synthetic trial. No comparative performance claim.',
      'Focus checks cover Chrome window flags/events in headless mode, not the physical desktop.',
      'Every planned read is attempted once, including after a refusal. No input or mutation is replayed.',
    ],
  };
  let unexpectedMethods = 0;
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      unexpectedMethods++;
      return response.writeHead(405).end();
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(
      '<!doctype html><title>Static visual read fixture</title><h1>Static fixture</h1>' +
        '<input aria-label="Draft" value="unchanged synthetic draft"><p>Read-only sample</p>',
    );
  });
  let rig, peer;
  let peerCalls = 0;
  const started = performance.now();
  output.write(report);
  try {
    await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    rig = await createRig(origin, {
      backend: 'agentlane',
      skipOpen: true,
      headed: false,
      resourceMode: 'conserve',
      timeout: 15000,
    });
    report.browser = rig.metadata.browserVersion.product;
    const popup = rig.human2;
    await popup.goto(new URL('setup.html', rig.worker.url()).href);
    await popup.locator('#origins').fill(origin);
    await popup.locator('#consent').check();
    await popup.locator('#prepare').click();
    await popup.locator('#access-consent').waitFor({ state: 'hidden' });
    await popup.goto(origin + '/human-two');
    await rig.call('open', { url: origin + '/agent' });
    await rig.ready();
    peer = new Client({ name: 'visual-read-idle-peer', version: '1' });
    await peer.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.js')],
        stderr: 'pipe',
        env: {
          ...process.env,
          AGENTLANE_STATE_DIR: rig.bridgeState,
          AGENTLANE_RESOURCE_MODE: 'conserve',
        },
      }),
    );
    const peerCall = async (op, args) => {
      peerCalls++;
      const reply = await peer.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
        timeout: 15000,
      });
      if (reply.isError) throw invalid(reply.structuredContent?.code ?? 'PEER_REFUSED');
      try {
        return reply.structuredContent ?? JSON.parse(reply.content.at(-1).text);
      } catch {
        throw invalid('INVALID_PEER_RECEIPT');
      }
    };
    await peerCall('open', { url: origin + '/peer' });
    const activeBefore = await rig.call('open', { action: 'status' });
    const peerBefore = await peerCall('open', { action: 'status' });
    if (
      !activeBefore.surface?.id ||
      !peerBefore.surface?.id ||
      activeBefore.surface.id === peerBefore.surface.id ||
      activeBefore.surface.control !== 'AGENT_CONTROL' ||
      peerBefore.surface.control !== 'AGENT_CONTROL' ||
      activeBefore.surface.connected !== true ||
      peerBefore.surface.connected !== true
    )
      throw invalid('INDEPENDENT_OWNERS_NOT_ESTABLISHED');
    report.independentOwnersEstablished = true;
    await rig.worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const windows = await chrome.windows.getAll();
      globalThis.visualReadBefore = {
        tabs: tabs
          .map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, url: t.url }))
          .sort((a, b) => a.id - b.id),
        windows: windows
          .map((w) => ({ id: w.id, focused: w.focused, state: w.state }))
          .sort((a, b) => a.id - b.id),
      };
      globalThis.visualReadEvents = {
        tabActivations: 0,
        tabStructureChanges: 0,
        focusChanges: 0,
        noWindowFocusEvents: 0,
      };
      chrome.tabs.onActivated.addListener(() => visualReadEvents.tabActivations++);
      for (const event of [
        chrome.tabs.onCreated,
        chrome.tabs.onRemoved,
        chrome.tabs.onMoved,
        chrome.tabs.onAttached,
        chrome.tabs.onDetached,
      ])
        event.addListener(() => visualReadEvents.tabStructureChanges++);
      chrome.windows.onFocusChanged.addListener((id) => {
        if (id === chrome.windows.WINDOW_ID_NONE) visualReadEvents.noWindowFocusEvents++;
        else visualReadEvents.focusChanges++;
      });
    });
    const idlePeerCalls = peerCalls;
    const burstStarted = performance.now();
    report.stage = 'burst';
    // No pacing, adaptive work, retries, peer requests or page inspection occurs
    // inside this loop. Pixel payloads and frame tokens remain local variables.
    for (let index = 0; index < workload.screenshotAttempts; index++) {
      const at = performance.now();
      report.attempts++;
      let succeeded = false;
      try {
        const shot = await rig.call('screenshot');
        if (
          typeof shot.data !== 'string' ||
          !shot.data.startsWith('iVBORw0KGgo') ||
          typeof shot.frame !== 'string' ||
          !shot.frame ||
          shot.width !== 1100 ||
          shot.height !== 760
        )
          throw invalid('INVALID_SCREENSHOT_RECEIPT');
        report.successfulScreenshots++;
        succeeded = true;
      } catch (error) {
        report.failures.push({ stage: 'read', attempt: index + 1, ...errorMetadata(error) });
      } finally {
        const duration = rounded(performance.now() - at);
        report.durationsMs.push(duration);
        if (succeeded) report.successesMs.push(duration);
      }
    }
    report.burstElapsedMs = rounded(performance.now() - burstStarted);
    report.idlePeerUnqueriedDuringBurst = peerCalls === idlePeerCalls;
    report.stage = 'checks';
    report.browserChecks = await rig.worker.evaluate(async () => {
      const before = globalThis.visualReadBefore;
      const tabs = (await chrome.tabs.query({}))
        .map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, url: t.url }))
        .sort((a, b) => a.id - b.id);
      const windows = (await chrome.windows.getAll())
        .map((w) => ({ id: w.id, focused: w.focused, state: w.state }))
        .sort((a, b) => a.id - b.id);
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return {
        tabsUnchanged: same(before.tabs, tabs),
        windowsUnchanged: same(before.windows, windows),
        tabCountUnchanged: before.tabs.length === tabs.length,
        windowCountUnchanged: before.windows.length === windows.length,
        ...globalThis.visualReadEvents,
      };
    });
    report.draftUnchanged =
      (await rig.human.locator('input').inputValue()) === 'unchanged synthetic draft';
    const activeAfter = await rig.call('open', { action: 'status' });
    report.activeOwnerPreserved =
      activeAfter.surface?.id === activeBefore.surface.id &&
      activeAfter.surface.control === 'AGENT_CONTROL' &&
      activeAfter.surface.connected === true;
    const peerAfter = await peerCall('open', { action: 'status' });
    report.idlePeerPreserved =
      peerAfter.surface?.id === peerBefore.surface.id &&
      peerAfter.surface.control === 'AGENT_CONTROL' &&
      peerAfter.surface.connected === true;
    if (
      !report.idlePeerUnqueriedDuringBurst ||
      !report.draftUnchanged ||
      !report.idlePeerPreserved ||
      !report.activeOwnerPreserved ||
      !report.browserChecks.tabsUnchanged ||
      !report.browserChecks.windowsUnchanged ||
      report.browserChecks.tabActivations ||
      report.browserChecks.tabStructureChanges ||
      report.browserChecks.focusChanges
    )
      report.failures.push({ stage: 'checks', code: 'SYNTHETIC_STATE_CHANGED' });
    if (report.attempts !== 32 || report.successfulScreenshots !== 32)
      report.failures.push({ stage: 'count', code: 'INCOMPLETE_VISUAL_READ_BURST' });
  } catch (error) {
    report.failures.push({ stage: report.stage, ...errorMetadata(error) });
  } finally {
    report.stage = 'cleanup';
    try {
      await peer?.close();
    } catch (error) {
      report.failures.push({ stage: 'peer-cleanup', ...errorMetadata(error) });
    }
    try {
      await rig?.close();
    } catch (error) {
      report.failures.push({ stage: 'rig-cleanup', ...errorMetadata(error) });
    }
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    report.unexpectedMethods = unexpectedMethods;
    if (unexpectedMethods)
      report.failures.push({ stage: 'server', code: 'UNEXPECTED_NON_READ_REQUEST' });
    report.latency = {
      allAttempts: distribution(report.durationsMs),
      successfulReads: distribution(report.successesMs),
      method: 'nearest-rank',
    };
    report.elapsedMs = rounded(performance.now() - started);
    report.success =
      report.attempts === 32 && report.successfulScreenshots === 32 && report.failures.length === 0;
    report.stage = 'complete';
    output.write(report);
  }
  console.log(JSON.stringify(report));
  if (!report.success) process.exitCode = 1;
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2) throw Error('This fixed fixture accepts no command-line options');
  await runVisualReadBurst();
}
