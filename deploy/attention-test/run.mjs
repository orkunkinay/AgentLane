import { assertPrivateDisplay } from './guard.mjs';
assertPrivateDisplay();
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { arch, release, loadavg } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './rig.mjs';
const mixedScoped = process.env.AGENTLANE_ATTENTION_SCOPED === '1';
const effects = [],
  scopedEffects = [];
const scopedModule = mixedScoped ? await import('./scoped.mjs') : null;
const scopedValues = mixedScoped ? scopedModule.scopedValues() : [];
const server = http.createServer(async (req, res) => {
  if (mixedScoped && req.url === '/scoped-submit') {
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = '';
    try {
      for await (const part of req) {
        body += part;
        if (Buffer.byteLength(body) > 256) return res.writeHead(413).end();
      }
    } catch {
      res.destroy();
      return;
    }
    if (!scopedValues.includes(body)) return res.writeHead(400).end();
    scopedEffects.push(body);
    return res.end(body);
  }
  if (mixedScoped && req.url === '/scoped') {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(scopedModule.scopedPage());
  }
  if (req.url === '/submit') {
    let body = '';
    for await (const part of req) body += part;
    effects.push(body);
    res.end('ok');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/seed' || req.url === '/human-two')
    res.end(
      '<!doctype html><title>Private human fixture</title><input id="human" autofocus><script>document.querySelector("input").focus()</script>',
    );
  else
    res.end(
      "<!doctype html><title>Private agent fixture</title><input id=\"value\" style=\"position:absolute;left:40px;top:60px;width:240px;height:40px\"><button style=\"position:absolute;left:40px;top:140px;width:160px;height:40px\" onclick=\"fetch('/submit',{method:'POST',body:document.querySelector('input').value}).then(()=>document.querySelector('input').value='')\">Submit</button>",
    );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
let rig,
  client,
  scopedOwner,
  observer,
  observerText = '';
const report = {
  schema: 1,
  recordedAt: new Date().toISOString(),
  runtime: { node: process.version, arch: arch(), kernel: release(), loadAtStart: loadavg() },
  sourceHashes: Object.fromEntries(
    await Promise.all(
      [
        'extension/lane.js',
        'extension/worker.js',
        'src/native-host.js',
        'src/mcp.js',
        'src/client.js',
        'deploy/attention-test/rig.mjs',
        'deploy/attention-test/observer.c',
        'deploy/attention-test/run.mjs',
        'deploy/attention-test/guard.mjs',
        'deploy/attention-test/native-host.sh',
        ...(mixedScoped
          ? [
              'deploy/attention-test/scoped.mjs',
              'src/platform/index.js',
              'src/platform/session.js',
              'src/platform/chrome.js',
              'src/platform/grants.js',
              'src/platform/policy.js',
              'src/attention-firewall.js',
              'src/capture-queue.js',
              'extension/scoped.js',
              'extension/semantic.js',
            ]
          : []),
      ].map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      ]),
    ),
  ),
  environment: 'private Linux Xvfb container',
  requestedPolicy: process.env.AGENTLANE_RESOURCE_MODE || 'automatic',
  physicalMacOS: false,
  network: 'none',
  sandboxRequired: true,
  agents: 2,
  agentInterfaces: mixedScoped ? ['mcp', 'scoped-sdk'] : ['mcp', 'mcp'],
  rounds: 20,
  mcpProgress: [],
  status: 'failed',
  effects: [],
};
try {
  let second;
  if (mixedScoped) {
    rig = await createRig(origin, {
      backend: 'agentlane',
      headed: true,
      timeout: 20000,
      skipOpen: true,
    });
    scopedOwner = await scopedModule.createScopedOwner(rig, origin, report.rounds);
    report.scoped = scopedOwner.metadata;
    await rig.call('open', { url: origin + '/agent' });
  } else {
    rig = await createRig(origin, { backend: 'agentlane', headed: true, timeout: 20000 });
    client = new Client({ name: 'private-attention-second', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['/app/src/mcp.js'],
        env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
        stderr: 'pipe',
      }),
    );
    second = async (op, args = {}) => {
      const r = await client.callTool({ name: 'lane_' + op, arguments: args }, undefined, {
        timeout: 20000,
      });
      if (r.isError) {
        const error = Error('AgentLane tool failure');
        const details = r.structuredContent;
        if (/^[A-Z][A-Z_]{1,63}$/.test(details?.code)) error.name = details.code;
        if (details?.mayHaveExecuted === false) error.refusedBeforeDispatch = true;
        const scope = details?.resource?.scope;
        if (['owner', 'shared'].includes(scope)) error.resourceScope = scope;
        throw error;
      }
      return op === 'screenshot'
        ? { ...JSON.parse(r.content[1].text) }
        : JSON.parse(r.content[0].text);
    };
    await second('open', { url: origin + '/agent' });
  }
  await rig.human.bringToFront();
  await rig.worker.evaluate(
    async ({ humanWindow, origin }) => {
      await chrome.windows.update(humanWindow, { focused: true });
      const human = (await chrome.tabs.query({ windowId: humanWindow })).find(
        (t) => t.url === origin + '/seed',
      );
      await chrome.tabs.update(human.id, { active: true });
    },
    { humanWindow: rig.metadata.humanWindow, origin },
  );
  await rig.human.locator('#human').focus();
  await new Promise((r) => setTimeout(r, 500));
  await rig.worker.evaluate(
    ({ humanWindow }) => {
      globalThis.attentionEvents = { humanTabActivations: 0, foregroundChanges: 0 };
      chrome.tabs.onActivated.addListener((e) => {
        if (e.windowId === humanWindow) attentionEvents.humanTabActivations++;
      });
      chrome.windows.onFocusChanged.addListener((id) => {
        if (id !== humanWindow && id !== chrome.windows.WINDOW_ID_NONE)
          attentionEvents.foregroundChanges++;
      });
    },
    { humanWindow: rig.metadata.humanWindow },
  );
  observer = spawn('/usr/local/bin/attention-observer', [], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  observer.stdout.on('data', (chunk) => {
    observerText += chunk;
  });
  for (let i = 0; !observerText.includes('observer_ready') && i < 100; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert(observerText.includes('observer_ready'));
  const start = performance.now();
  const legacyWorkloads = (mixedScoped ? [rig.call] : [rig.call, second]).map(
    async (call, index) => {
      const progress = { completed: 0 };
      report.mcpProgress.push(progress);
      const invoke = async (op, args) => {
        progress.phase = op;
        try {
          return await call(op, args);
        } catch (error) {
          progress.failure = {
            code: /^[A-Z][A-Z_]{1,63}$/.test(error.name) ? error.name : 'UNCLASSIFIED',
            beforeDispatch: error.refusedBeforeDispatch === true,
            resourceScope: error.resourceScope,
          };
          throw error;
        }
      };
      for (let round = 0; round < report.rounds; round++) {
        const frame = async () => (await invoke('screenshot')).frame;
        await invoke('click', { frame: await frame(), x: 130, y: 80 });
        await invoke('type', { frame: await frame(), text: `agent-${index}-round-${round}` });
        await invoke('click', { frame: await frame(), x: 120, y: 160 });
        await invoke('screenshot');
        progress.completed++;
      }
      progress.phase = 'complete';
    },
  );
  // Finish measuring each independent owner even if the other fails. Never
  // rerun an input. Retain partial effect counts and the refusal phase.
  const workloads = [...legacyWorkloads];
  if (mixedScoped) workloads.push(scopedOwner.run());
  const outcomes = await Promise.allSettled(workloads);
  report.workloads = outcomes.map(({ status }) => status);
  report.workloadMs = performance.now() - start;
  observer.kill('SIGINT');
  await new Promise((r) => observer.once('exit', r));
  observer = null;
  await new Promise((r) => setTimeout(r, 300));
  report.observer = JSON.parse(observerText.trim().split('\n').at(-1));
  const characters = await rig.human.locator('#human').inputValue();
  report.humanKeysReceived = characters.length;
  report.exactKeys = characters === 'x'.repeat(report.observer.keysSent);
  report.chromeEvents = await rig.worker.evaluate(() => globalThis.attentionEvents);
  report.browser = rig.metadata.browserVersion;
  report.effects = [...effects, ...(mixedScoped ? scopedEffects : [])].sort();
  if (mixedScoped) {
    report.mcpEffects = [...effects].sort();
    report.scopedEffects = [...scopedEffects].sort();
  }
  for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
  if (mixedScoped) {
    assert.deepEqual(
      report.mcpEffects,
      Array.from({ length: report.rounds }, (_, round) => `agent-0-round-${round}`).sort(),
    );
    assert.deepEqual(report.scopedEffects, scopedValues.slice().sort());
    assert.equal(report.scoped.fills, report.rounds);
    assert.equal(report.scoped.clicks, report.rounds);
    assert.equal(report.scoped.markerChecks, report.rounds * 2);
  }
  assert.equal(report.observer.focusChanges, 0);
  assert.equal(report.observer.activeWindowChanges, 0);
  assert.equal(report.observer.pointerChanges, 0);
  assert.equal(report.observer.clipboardViolations, 0);
  assert(report.observer.clipboardChecks > 0);
  assert(report.exactKeys);
  assert.equal(report.chromeEvents.humanTabActivations, 0);
  assert.equal(report.chromeEvents.foregroundChanges, 0);
  assert.deepEqual(
    report.effects,
    Array.from({ length: 2 }, (_, agent) =>
      Array.from({ length: report.rounds }, (_, round) => `agent-${agent}-round-${round}`),
    )
      .flat()
      .sort(),
  );
  report.status = 'passed';
} catch (error) {
  report.error = String(error.message).slice(0, 1000);
  process.exitCode = 1;
} finally {
  if (observer) {
    observer.kill('SIGINT');
    await new Promise((r) => observer.once('exit', r));
  }
  if (observerText && !report.observer) report.observerRaw = observerText;
  if (scopedOwner) {
    try {
      await scopedOwner.close();
    } catch (error) {
      report.scopedCleanup = error.code ?? error.name;
      report.status = 'failed';
      process.exitCode = 1;
    }
  }
  await client?.close().catch(() => {});
  await rig?.close().catch(() => {});
  await new Promise((r) => server.close(r));
  report.finalEffects = { mcp: effects.length, sdk: scopedEffects.length };
  if (effects.length + scopedEffects.length !== report.effects.length) {
    report.status = 'failed';
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
}
