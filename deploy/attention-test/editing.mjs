import { assertEditingDisplay } from './guard.mjs';
assertEditingDisplay();
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { networkInterfaces, loadavg, release } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './rig.mjs';
import {
  editingConfiguration,
  editingPlan,
  expectedEditingEffects,
  installEditingEvents,
} from './editing-plan.mjs';
import { startEditingHelper } from './editing-helper.mjs';
const config = editingConfiguration(process.env);
assert(
  Object.values(networkInterfaces())
    .flat()
    .every((row) => row.internal),
  'Private loopback-only fixture required',
);
const expected = expectedEditingEffects(config.owners),
  effects = [],
  clients = [];
const report = {
  schema: 1,
  mode: 'virtual-editing',
  recordedAt: new Date().toISOString(),
  runtime: { node: process.version, arch: process.arch, kernel: release(), loadAtStart: loadavg() },
  configuration: config,
  physicalMacOS: false,
  network: 'none',
  sandboxRequired: true,
  status: 'failed',
  effects: [],
  ownerProgress: [],
  human: { cycles: 0, steps: 0, tabSwitches: 0, expectedPages: ['', ''], stepLatencyMs: [] },
};
let rig,
  helper,
  helperFinal,
  agentsDone = false,
  humanStop = false,
  timer,
  watchdog;
const server = http.createServer(async (req, res) => {
  if (req.url === '/submit') {
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (Buffer.byteLength(body) > 128) return res.writeHead(413).end();
    }
    if (!expected.includes(body)) return res.writeHead(400).end();
    effects.push(body);
    return res.end('ok');
  }
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/seed' || req.url === '/human-two')
    res.end(
      '<!doctype html><title>Synthetic editing fixture</title><input id=human style="width:800px" autofocus><script>document.querySelector("input").focus()</script>',
    );
  else
    res.end(
      "<!doctype html><title>Synthetic agent fixture</title><input id=value style=\"position:absolute;left:40px;top:60px;width:240px;height:40px\"><button style=\"position:absolute;left:40px;top:140px;width:160px;height:40px\" onclick=\"fetch('/submit',{method:'POST',body:document.querySelector('input').value}).then(()=>document.querySelector('input').value='')\">Submit</button>",
    );
});
let origin;
watchdog = setTimeout(() => {
  console.log(
    JSON.stringify({
      ...report,
      status: 'failed',
      errorCode: 'TRIAL_WATCHDOG',
      finalEffects: effects.slice().sort(),
    }),
  );
  process.exit(1);
}, 210000);
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  report.sourceHashes = Object.fromEntries(
    await Promise.all(
      [
        'deploy/attention-test/editing.mjs',
        'deploy/attention-test/editing-helper.mjs',
        'deploy/attention-test/editing-plan.mjs',
        'deploy/attention-test/editing-observer.c',
        'deploy/attention-test/rig.mjs',
        'deploy/attention-test/guard.mjs',
        '/usr/local/bin/attention-editing-observer',
        'src/native-host.js',
        'src/capture-queue.js',
        'src/attention-firewall.js',
        'extension/lane.js',
        'extension/worker.js',
      ].map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      ]),
    ),
  );
  rig = await createRig(origin, { backend: 'agentlane', headed: true, timeout: 20000 });
  const calls = [rig.call];
  for (let owner = 1; owner < config.owners; owner++) {
    const client = new Client({ name: 'editing-owner-' + owner, version: '1' });
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['/app/src/mcp.js'],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
      stderr: 'pipe',
    });
    await client.connect(transport);
    transport.stderr?.on('data', () => {});
    const call = async (op, args = {}) => {
      const reply = await client.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
        timeout: 20000,
      });
      if (reply.isError) {
        const error = Error('Owner operation refused');
        const details = reply.structuredContent;
        error.code = /^[A-Z_]{1,64}$/.test(details?.code) ? details.code : 'UNCLASSIFIED';
        error.beforeDispatch = details?.mayHaveExecuted === false;
        error.resourceScope = ['owner', 'shared'].includes(details?.resource?.scope)
          ? details.resource.scope
          : undefined;
        throw error;
      }
      return op === 'screenshot'
        ? JSON.parse(reply.content[1].text)
        : JSON.parse(reply.content[0].text);
    };
    await call('open', { url: origin + '/agent' });
    calls.push(call);
  }
  await rig.human.bringToFront();
  const humanIds = await rig.worker.evaluate(
    async ({ windowId, origin }) => {
      await chrome.windows.update(windowId, { focused: true });
      const tabs = await chrome.tabs.query({ windowId });
      const ids = ['/seed', '/human-two'].map(
        (path) => tabs.find((tab) => tab.url === origin + path).id,
      );
      await chrome.tabs.update(ids[0], { active: true });
      return ids;
    },
    { windowId: rig.metadata.humanWindow, origin },
  );
  await rig.human.locator('#human').focus();
  await new Promise((resolve) => setTimeout(resolve, 500));
  await rig.worker.evaluate(installEditingEvents, { humanWindow: rig.metadata.humanWindow });
  helper = await startEditingHelper();
  const start = performance.now();
  timer = setTimeout(() => {
    humanStop = true;
    report.deadline = true;
  }, config.deadlineMs);
  const humanWork = (async () => {
    let pageIndex = 0;
    for (let cycle = 0; cycle < config.maxCycles && !humanStop; cycle++) {
      if (agentsDone && cycle >= 4) return;
      const began = performance.now(),
        page = pageIndex === 0 ? rig.human : rig.human2;
      for (const step of editingPlan(cycle)) {
        if (humanStop) throw Error('Synthetic editing deadline');
        const stepStarted = performance.now();
        await helper.command(step.command);
        await page.waitForFunction(
          ({ value, selection }) => {
            const input = document.querySelector('#human');
            return (
              input.value === value &&
              (!selection ||
                (input.selectionStart === selection[0] && input.selectionEnd === selection[1]))
            );
          },
          { value: step.value, selection: step.selection },
          { timeout: 2000 },
        );
        report.human.stepLatencyMs.push(performance.now() - stepStarted);
        report.human.steps++;
        report.human.expectedPages[pageIndex] = step.value;
      }
      report.human.cycles++;
      if (config.tabs) {
        const destination = humanIds[1 - pageIndex],
          count = report.human.tabSwitches + 1;
        await rig.worker.evaluate((tab) => {
          if (editingEvents.pending) throw Error('Unfinished planned tab event');
          editingEvents.pending = { tab, until: Date.now() + 1500 };
        }, destination);
        await helper.command('switch');
        const until = performance.now() + 2000;
        for (;;) {
          const state = await rig.worker.evaluate(() => globalThis.editingEvents);
          if (state.plannedTabActivations === count && state.pending === null) break;
          assert(performance.now() < until, 'Planned tab switch not observed');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        pageIndex = 1 - pageIndex;
        report.human.tabSwitches++;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, config.cycleMs - (performance.now() - began))),
      );
    }
    throw Error('Synthetic editing budget exhausted');
  })();
  humanWork.catch(() => {});
  const ownerWork = calls.map(async (call, owner) => {
    const progress = { owner, completed: 0 };
    report.ownerProgress.push(progress);
    const invoke = async (op, args) => {
      if (humanStop) throw Error('Workload deadline');
      progress.phase = op;
      return call(op, args);
    };
    try {
      for (let round = 0; round < config.rounds; round++) {
        if (humanStop) throw Error('Workload deadline');
        const frame = async () => {
          progress.phase = 'screenshot';
          return (await invoke('screenshot')).frame;
        };
        progress.phase = 'click';
        await invoke('click', { frame: await frame(), x: 130, y: 80 });
        progress.phase = 'type';
        await invoke('type', { frame: await frame(), text: `agent-${owner}-round-${round}` });
        progress.phase = 'submit';
        await invoke('click', { frame: await frame(), x: 120, y: 160 });
        await frame();
        progress.completed++;
      }
      progress.phase = 'complete';
    } catch (error) {
      progress.failure = {
        code: error.code || error.name,
        beforeDispatch: error.beforeDispatch ?? error.refusedBeforeDispatch === true,
        resourceScope: error.resourceScope,
      };
      throw error;
    }
  });
  const outcomes = await Promise.allSettled(ownerWork);
  agentsDone = true;
  report.ownerOutcomes = outcomes.map((row) => row.status);
  const humanOutcome = await Promise.allSettled([humanWork]);
  report.workloadMs = performance.now() - start;
  report.humanOutcome = humanOutcome[0].status;
  helperFinal = await helper.stop();
  helper = null;
  report.observer = helperFinal;
  report.chromeEvents = await rig.worker.evaluate(() => globalThis.editingEvents);
  report.browser = rig.metadata.browserVersion;
  report.human.finalPages = await Promise.all(
    [rig.human, rig.human2].map((page) => page.locator('#human').inputValue()),
  );
  report.effects = effects.slice().sort();
  assert(!report.deadline);
  assert(outcomes.every((row) => row.status === 'fulfilled'));
  assert.equal(humanOutcome[0].status, 'fulfilled');
  assert.deepEqual(report.effects, expected);
  assert.deepEqual(report.human.finalPages, report.human.expectedPages);
  assert(report.human.cycles >= 4);
  assert.equal(report.human.steps, report.human.cycles * 8);
  for (const key of [
    'focusChanges',
    'activeWindowChanges',
    'pointerChanges',
    'clipboardViolations',
    'partialStep',
  ])
    assert.equal(helperFinal[key], 0, key);
  assert(helperFinal.clipboardChecks > 0);
  assert(helperFinal.copyChecks >= report.human.cycles);
  assert(helperFinal.sentinelChecks > 0);
  assert.equal(helperFinal.sentinelVersions, report.human.cycles);
  assert.equal(helperFinal.cycles, report.human.cycles);
  assert.equal(helperFinal.verifiedClipboardGenerations, report.human.cycles * 2);
  assert.equal(helperFinal.switches, report.human.tabSwitches);
  assert.equal(report.chromeEvents.plannedTabActivations, report.human.tabSwitches);
  assert.equal(report.chromeEvents.unexpectedTabActivations, 0);
  assert.equal(report.chromeEvents.foregroundChanges, 0);
  assert.equal(report.chromeEvents.pending, null);
  report.status = 'passed';
} catch (error) {
  report.errorCode = error.code || error.name;
  report.error = String(error.message).slice(0, 256);
  process.exitCode = 1;
} finally {
  humanStop = true;
  clearTimeout(timer);
  if (helper) {
    try {
      report.observer = await helper.stop();
    } catch (error) {
      report.observerFailure = error.name;
    }
  }
  const closed = await Promise.allSettled(clients.map((client) => client.close()));
  if (closed.some((row) => row.status === 'rejected')) {
    report.status = 'failed';
    report.ownerCleanupFailed = true;
    process.exitCode = 1;
  }
  try {
    await rig?.close();
  } catch {
    report.status = 'failed';
    report.rigCleanupFailed = true;
    process.exitCode = 1;
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  report.finalEffects = effects.slice().sort();
  if (report.finalEffects.length !== report.effects.length) {
    report.status = 'failed';
    process.exitCode = 1;
  }
  clearTimeout(watchdog);
  console.log(JSON.stringify(report));
}
