import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const registryEnabled = !process.argv.includes('--no-registry');
const requireSuccess = process.argv.includes('--require-success');
const rounds = 6;
const root = await mkdtemp(join(tmpdir(), 'al-attention-cycles-'));
const workspacePath = join(root, 'workspace');
const controlPath = join(root, 'control');
const workspace = new Workspace(workspacePath, [
  { name: 'left.txt', body: 'initial' },
  { name: 'right.txt', body: 'initial' },
]);
const registry = registryEnabled ? new ControlRegistry(controlPath, true) : undefined;
const clients = [];
const effects = new Map();
const fixture = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname.startsWith('/save/')) {
    const id = url.pathname.slice('/save/'.length);
    const prior = effects.get(id) ?? [];
    effects.set(id, [...prior, performance.now()]);
    return res.end('saved');
  }
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html>
    <input aria-label="Synthetic human input">
    <button style="position:absolute;left:10px;top:70px;width:150px;height:40px"
      onclick="fetch('/save'+location.pathname,{method:'POST'})">Save</button>`);
});
await new Promise((ready) => fixture.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig,
  humanRun,
  stopHuman = false;

async function eventually(read, timeout = 2500, interval = 5) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    await delay(interval);
  }
}

async function connect(adapter, index) {
  const name = adapter + '-' + index;
  const file = join(root, name + '.json');
  await writeFile(
    file,
    JSON.stringify({
      [adapter]: adapter === 'browser' ? true : workspacePath,
      ...(registryEnabled ? { control: controlPath } : {}),
    }),
    { mode: 0o600 },
  );
  const client = new Client({ name: 'attention-cycle-' + name, version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(source, 'src/runtime-mcp.js'), file],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
      stderr: 'pipe',
    }),
  );
  const call = (intent, args = {}) =>
    client.callTool(
      {
        name: 'runtime_execute',
        arguments: { adapter, intent, arguments: args },
      },
      undefined,
      { timeout: 6500 },
    );
  assert(
    await eventually(async () => {
      const status = await client.callTool({ name: 'runtime_status' });
      const value = JSON.parse(status.content[0].text);
      return value[adapter] === 'connected' && !value.control;
    }),
  );
  return { adapter, name, call };
}

const known = (reply) =>
  reply.structuredContent?.code ??
  (/suspended/i.test(reply.content?.[0]?.text)
    ? 'SUSPENDED'
    : reply.isError
      ? 'UNCLASSIFIED'
      : 'OK');

async function capture(agent) {
  const result = await agent.call('observe');
  return result.isError
    ? { failure: known(result) }
    : { frame: JSON.parse(result.content[1].text).frame };
}

function beginBrowser(agent, frame) {
  return agent.call('point', { frame, x: 70, y: 90 });
}

function beginWorkspace(agent, version, body) {
  return agent.call('edit', { name: agent.document, version, body });
}

function effectCount(agent) {
  return agent.adapter === 'browser'
    ? (effects.get(agent.name)?.length ?? 0)
    : workspace.read(agent.document).version;
}

function waitForEffect(agent, before) {
  return eventually(
    () => {
      if (effectCount(agent) <= before) return undefined;
      return agent.adapter === 'browser' ? effects.get(agent.name).at(-1) : performance.now();
    },
    2000,
    4,
  );
}

function humanSelectedTab() {
  return rig.worker.evaluate(async (windowId) => {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    return tab?.id;
  }, rig.metadata.humanWindow);
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    skipOpen: true,
    timeout: 10000,
  });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human2.goto(origin + '/human-two');
  const browsers = [await connect('browser', 1), await connect('browser', 2)];
  const staged = [await connect('workspace', 1), await connect('workspace', 2)];
  staged[0].document = 'left.txt';
  staged[1].document = 'right.txt';
  for (const browser of browsers) {
    const opened = await browser.call('open', { url: origin + '/' + browser.name });
    assert(!opened.isError, opened.content[0].text);
    browser.surface = JSON.parse(opened.content[0].text).id;
    const page = await eventually(() =>
      rig.context.pages().find((page) => page.url() === origin + '/' + browser.name),
    );
    assert(page);
    await page.getByRole('button', { name: 'Save' }).waitFor();
  }
  const agents = [...browsers, ...staged];

  await rig.human2.bringToFront();
  const input = rig.human2.getByLabel('Synthetic human input');
  await input.focus();
  const selected = await humanSelectedTab();
  assert(Number.isSafeInteger(selected));
  let expectedInput = '';
  const inputTimes = [];
  humanRun = (async () => {
    while (!stopHuman && inputTimes.length < 800) {
      const digit = String(inputTimes.length % 10);
      const start = performance.now();
      await rig.human2.keyboard.insertText(digit);
      expectedInput += digit;
      assert.equal(await input.inputValue(), expectedInput);
      inputTimes.push(performance.now() - start);
      await delay(25);
    }
  })().catch((error) => {
    stopHuman = true;
    return error;
  });

  const cycles = [];
  for (let cycle = 1; cycle <= rounds; cycle++) {
    const inputsBeforeCycle = inputTimes.length;
    const observations = await Promise.all(browsers.map(capture));
    assert(
      observations.every(({ frame }) => typeof frame === 'string'),
      JSON.stringify(observations),
    );
    const counts = new Map(agents.map((agent) => [agent.name, effectCount(agent)]));
    const pauseAt = performance.now();
    assert.equal(attentionControl('pause', rig.bridgeState), true);
    const pausePublishedMs = performance.now() - pauseAt;
    const refusals = await Promise.all(
      agents.map(async (agent, index) => {
        const response =
          agent.adapter === 'browser'
            ? await beginBrowser(agent, observations[index].frame)
            : await beginWorkspace(agent, counts.get(agent.name), 'blocked-' + cycle);
        assert(response.isError, agent.name + ' accepted a mutation while paused');
        assert.match(response.content[0].text, /suspended|paused/i);
        return { agent: agent.name, code: known(response), elapsedMs: performance.now() - pauseAt };
      }),
    );
    for (const agent of agents) assert.equal(effectCount(agent), counts.get(agent.name));
    assert.equal(await humanSelectedTab(), selected);
    const pausedReads = await Promise.all([
      ...browsers.map((agent) => agent.call('open', { action: 'status' })),
      ...staged.map((agent) => agent.call('observe', { name: agent.document })),
    ]);
    for (const read of pausedReads) assert(!read.isError, read.content[0].text);
    for (const [index, agent] of browsers.entries()) {
      assert.equal(JSON.parse(pausedReads[index].content[0].text).surface.id, agent.surface);
    }

    const resumeAt = performance.now();
    assert.equal(attentionControl('resume', rig.bridgeState), false);
    const resumePublishedMs = performance.now() - resumeAt;
    const resumed = await Promise.all(
      agents.map(async (agent) => {
        const before = counts.get(agent.name);
        const observed = agent.adapter === 'browser' ? await capture(agent) : undefined;
        if (observed?.failure)
          return { agent: agent.name, stage: 'observation', code: observed.failure };
        const witness = waitForEffect(agent, before);
        const response =
          agent.adapter === 'browser'
            ? await beginBrowser(agent, observed.frame)
            : await beginWorkspace(agent, before, 'cycle-' + cycle);
        const responseMs = performance.now() - resumeAt;
        const effectAt = await witness;
        assert.equal(effectCount(agent), before + (effectAt === undefined ? 0 : 1));
        if (agent.adapter === 'workspace' && effectAt !== undefined)
          assert.equal(workspace.read(agent.document).body, 'cycle-' + cycle);
        return {
          agent: agent.name,
          code: known(response),
          failure: response.isError
            ? (response.structuredContent?.message ?? response.content[0]?.text)
            : undefined,
          recovery: response.isError ? response.structuredContent?.recovery : undefined,
          responseMs,
          effectMs: effectAt === undefined ? undefined : effectAt - resumeAt,
          retrySafe: response.structuredContent?.retrySafe,
        };
      }),
    );
    if (requireSuccess)
      assert(
        resumed.every(({ code, effectMs }) => code === 'OK' && effectMs !== undefined),
        JSON.stringify(resumed),
      );
    assert.equal(await humanSelectedTab(), selected);
    if (stopHuman) throw await humanRun;
    const humanInputs = inputTimes.length - inputsBeforeCycle;
    assert(humanInputs > 0, 'Synthetic input must overlap each complete cycle.');
    cycles.push({ cycle, pausePublishedMs, resumePublishedMs, refusals, resumed, humanInputs });
  }
  stopHuman = true;
  const humanError = await humanRun;
  if (humanError) throw humanError;
  assert(inputTimes.length >= rounds);
  assert.equal(await input.inputValue(), expectedInput);
  console.log(
    JSON.stringify({
      registryEnabled,
      clients: agents.length,
      cycles,
      human: {
        deliveredInputs: inputTimes.length,
        longestInputMs: Math.max(...inputTimes),
        selectedTabPreserved: true,
      },
    }),
  );
} finally {
  stopHuman = true;
  await humanRun;
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  registry?.close();
  workspace.close();
  await new Promise((done) => fixture.close(done));
  await rm(root, { recursive: true, force: true });
}
