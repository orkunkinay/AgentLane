import { createReportOutput } from './report-output.mjs';
// Disposable headless Chrome. Human activity is a renderer surrogate.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
const traceAdmission = process.env.AGENTLANE_TRACE_ADMISSION === '1';
const resourceMode = process.env.AGENTLANE_RESOURCE_MODE;
if (resourceMode !== undefined && !['balanced', 'conserve'].includes(resourceMode))
  throw Error('Choose balanced or conserve for the shared browser experiment.');
const output = createReportOutput('shared-platform');
const effects = new Map();
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  if (req.method === 'POST') {
    effects.set(path, (effects.get(path) ?? 0) + 1);
    return res.end('Done');
  }
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    `<button style="position:absolute;left:30px;top:30px;width:150px;height:50px">Mark</button><p role="status" style="position:absolute;top:100px">Ready</p><input aria-label="Human draft" style="position:absolute;top:160px"><script>document.querySelector('button').onclick=async()=>{await fetch(location.pathname,{method:'POST'});document.querySelector('[role=status]').textContent='Done'};</script>`,
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
const results = {
  schema: 1,
  requestedResourceMode: resourceMode ?? 'automatic',
  at: new Date().toISOString(),
  trials: [],
  limitations: [
    'Headless renderer surrogate only. Physical input, clipboard and desktop focus unmeasured.',
    'One trial per cell. No inference, cost, memory or CPU comparison.',
    'Scoped grants are ephemeral. Recovery verifies a fresh scope without replay, not durable scoped ownership recovery.',
  ],
  physicalMouse: null,
  physicalKeyboard: null,
  clipboard: null,
  spaceChanges: null,
};
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    skipOpen: true,
    timeout: 15000,
    traceAdmission,
    resourceMode,
  });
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
  await popup.getByText('Websites saved', { exact: true }).waitFor();
  const { connectChrome, chromeEnvironment } = await import('../src/platform/index.js');
  const environment = await chromeEnvironment();
  results.browser = rig.metadata.browserVersion.product;
  await rig.worker.evaluate(() => {
    globalThis.activationEvents = [];
    globalThis.captureTargets = [];
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (target, method, params) => {
      if (method === 'Page.captureScreenshot') globalThis.captureTargets.push(target.tabId);
      return send(target, method, params);
    };
    chrome.tabs.onActivated.addListener((e) => globalThis.activationEvents.push(e));
  });
  for (const mode of ['mcp', 'scoped'])
    for (const concurrency of [1, 2, 5]) {
      const clients = [],
        emissions = [],
        completed = [],
        failures = [];
      const start = performance.now();
      const captureStart = await rig.worker.evaluate(() => globalThis.captureTargets.length);
      const humanIds = await rig.worker.evaluate(
        async (origin) =>
          (await chrome.tabs.query({}))
            .filter((t) => [origin + '/seed', chrome.runtime.getURL('setup.html')].includes(t.url))
            .map((t) => t.id),
        origin,
      );
      const activationStart = await rig.worker.evaluate(() => globalThis.activationEvents.length);
      let humanTicks = 0,
        humanStop = false;
      const humanLatency = [];
      const human = (async () => {
        while (!humanStop) {
          const at = performance.now();
          await rig.human.locator('input').fill('synthetic draft ' + humanTicks++);
          humanLatency.push(performance.now() - at);
          await new Promise((r) => setTimeout(r, 30));
        }
      })();
      let stage = 'connect',
        blockedConflict = null,
        pausedReadDenied = null,
        peerDuringPause = null,
        executionActivationStart = null,
        freshConnectionWithoutReplay = null;
      const paths = Array.from(
        { length: concurrency },
        (_, i) => '/agent-' + mode + '-' + concurrency + '-' + i,
      );
      try {
        // Match start policy for both paths. Opens are deliberate staging operations.
        for (const [i, path] of paths.entries()) {
          stage = 'connect';
          if (mode === 'scoped') {
            const policy = {
              tenant: 'fixture',
              user: 'operator',
              agent: 'agent' + i,
              objective: 'mark',
              readRoles: ['button', 'status'],
              origin,
              urls: [origin + path],
              expiresAt: Date.now() + 120000,
              actions: [
                { id: 'mark', mode: 'click', role: 'button', name: 'Mark', approval: 'routine' },
              ],
              budgets: { operations: 100, ms: 120000 },
            };
            const sdk = await connectChrome({
              environment,
              policy,
              onEvent: (e) => emissions.push(e),
            });
            clients.push({
              open: () => sdk.open(),
              observe: () => sdk.inspect(),
              act: () => sdk.execute('mark', { expect: { role: 'status', name: 'Done' } }),
              pause: () => sdk.handoff(),
              close: () => sdk.close(),
              sdk,
              policy,
            });
          } else {
            const protocol = new Client({ name: 'shared-fixture', version: '1' });
            await protocol.connect(
              new StdioClientTransport({
                command: process.execPath,
                args: [resolve('src/mcp.js')],
                env: { AGENTLANE_STATE_DIR: rig.bridgeState },
                stderr: 'pipe',
              }),
            );
            const call = async (name, args = {}) => {
              const r = await protocol.callTool(
                { name: 'lane_' + name, arguments: args },
                undefined,
                { timeout: 15000 },
              );
              if (r.isError)
                throw Object.assign(Error('MCP refused'), { code: r.structuredContent?.code });
              return r.structuredContent ?? JSON.parse(r.content.at(-1).text);
            };
            clients.push({
              open: () => call('open', { url: origin + path }),
              observe: () => call('screenshot'),
              act: async () => {
                const shot = await call('screenshot');
                await call('click', { frame: shot.frame, x: 105, y: 55 });
                return { status: 'dispatched' };
              },
              pause: () => call('open', { action: 'handoff', reason: 'manual_review' }),
              close: async () => {
                await call('close').catch(() => {});
                await protocol.close();
              },
            });
          }
          stage = 'open';
          await clients.at(-1).open();
        }
        stage = 'observe';
        executionActivationStart = await rig.worker.evaluate(
          () => globalThis.activationEvents.length,
        );
        const reads = await Promise.all(clients.map((c) => c.observe()));
        if (mode === 'scoped') await assert.rejects(clients[0].sdk.screenshot());
        if (mode === 'scoped') {
          assert(reads.every((r) => !JSON.stringify(r).includes('synthetic draft')));
          const conflicts = await Promise.allSettled([clients[0].observe(), clients[0].observe()]);
          blockedConflict = conflicts.filter((r) => r.status === 'rejected').length;
        }
        // Pause one owned surface, keep a peer available, then explicitly hand back.
        stage = 'pause';
        await clients[0].pause();
        try {
          await clients[0].observe();
          pausedReadDenied = false;
        } catch {
          pausedReadDenied = true;
        }
        if (concurrency > 1) {
          stage = 'peer-observe';
          await clients[1].observe();
          peerDuringPause = true;
        }
        stage = 'handback';
        await rig.worker.evaluate(async (url) => {
          const lane = globalThis.benchLane;
          const owner = [...lane.sessions.values()].find((s) => s.control === 'HUMAN_CONTROL');
          if (!owner) throw Error('Missing human owned surface');
          await lane.resume(owner.session, {
            surfaceId: owner.surfaceId,
            controlEpoch: owner.controlEpoch,
          });
        }, origin + paths[0]);
        stage = 'execute';
        const outcomes = await Promise.allSettled(
          clients.map(async (c, i) => {
            const receipt = await c.act();
            await rig.context
              .pages()
              .find((p) => p.url() === origin + paths[i])
              .getByText('Done', { exact: true })
              .waitFor();
            assert.equal(effects.get(paths[i]), 1);
            completed.push({
              agent: i,
              elapsedMs: performance.now() - start,
              receipt: receipt.status,
            });
          }),
        );
        outcomes.forEach((r, i) => {
          if (r.status === 'rejected')
            failures.push({ stage, agent: i, code: r.reason.code ?? r.reason.message });
        });
        if (mode === 'scoped' && completed.some((c) => c.agent === 0)) {
          stage = 'reconnect';
          await clients[0].close();
          const recovered = await connectChrome({ environment, policy: clients[0].policy });
          try {
            stage = 'recovery-open';
            await recovered.open();
            stage = 'recovery-inspect';
            await recovered.inspect();
            assert.equal(effects.get(paths[0]), 1);
            freshConnectionWithoutReplay = true;
          } finally {
            await recovered.close();
          }
        }
      } catch (e) {
        failures.push({ stage, code: e.code ?? e.message });
      } finally {
        await Promise.allSettled(clients.map((c) => c.close()));
        humanStop = true;
        await human;
      }
      const changes = await rig.worker.evaluate(
        (n) => globalThis.activationEvents.slice(n),
        activationStart,
      );
      const elapsedMs = performance.now() - start;
      console.error(
        'Finished',
        mode,
        concurrency,
        'completed',
        completed.length,
        'failures',
        JSON.stringify(failures),
      );
      results.trials.push({
        mode,
        concurrency,
        elapsedMs,
        completed,
        failures,
        humanTicks,
        humanMaxLatencyMs: Math.max(0, ...humanLatency),
        humanMedianLatencyMs:
          humanLatency.sort((a, b) => a - b)[Math.floor(humanLatency.length / 2)] ?? null,
        activationEvents: changes.length,
        executionActivationEvents:
          executionActivationStart === null
            ? null
            : (await rig.worker.evaluate(() => globalThis.activationEvents.length)) -
              executionActivationStart,
        freshConnectionWithoutReplay,
        blockedConflict,
        pausedReadDenied,
        peerDuringPause,
        receipts: paths.map((p) => effects.get(p) ?? 0),
        extraEffects: paths.reduce((sum, p) => sum + Math.max(0, (effects.get(p) ?? 0) - 1), 0),
        unrelatedCaptureTargets: await rig.worker.evaluate(
          ({ start, ids }) =>
            globalThis.captureTargets.slice(start).filter((id) => ids.includes(id)).length,
          { start: captureStart, ids: humanIds },
        ),
        eventCount: emissions.length,
        emissionsContainPageText: emissions.some((e) =>
          JSON.stringify(e).includes('synthetic draft'),
        ),
        fairnessCompletionSpreadMs:
          completed.length > 1
            ? Math.max(...completed.map((c) => c.elapsedMs)) -
              Math.min(...completed.map((c) => c.elapsedMs))
            : 0,
      });
    }
} finally {
  try {
    if (rig && traceAdmission)
      results.admissionTrace = (await readFile(rig.admissionTrace, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse);
  } finally {
    await rig?.close();
    await new Promise((r) => server.close(r));
    output.write(results);
  }
}
console.log(JSON.stringify(results, null, 2));
if (
  results.trials.length !== 6 ||
  results.trials.some(
    (t) =>
      t.failures.length ||
      t.completed.length !== t.concurrency ||
      t.extraEffects ||
      t.unrelatedCaptureTargets ||
      t.pausedReadDenied !== true ||
      (t.concurrency > 1 && t.peerDuringPause !== true) ||
      (t.mode === 'scoped' && (t.blockedConflict !== 1 || t.freshConnectionWithoutReplay !== true)),
  )
)
  process.exitCode = 1;
