import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requirePriority = process.argv.includes('--require-priority');
const synchronize = process.argv.includes('--synchronize');
assert(!synchronize || requirePriority);
const root = await mkdtemp(join(tmpdir(), 'al-handoff-admission-'));
const directory = join(root, 'workspace');
const control = join(root, 'control');
const config = join(root, 'runtime.json');
const preload = join(root, 'handoff-probe.mjs');
const witness = join(root, 'request-attempt');
const probeDone = join(root, 'probe-done');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const agent = new Client({ name: 'handoff-admission', version: '1' });
const peer = new Client({ name: 'handoff-peer', version: '1' });
let locked;

function connect(client, extra = []) {
  return client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [...extra, join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
      stderr: 'pipe',
    }),
  );
}

function call(client, name, arguments_, signal) {
  return client.callTool({ name, arguments: arguments_ }, undefined, { timeout: 4000, signal });
}

const read = (client) =>
  call(client, 'runtime_execute', {
    adapter: 'workspace',
    intent: 'observe',
    arguments: { name: 'note' },
  });
const edit = (version) =>
  call(agent, 'runtime_execute', {
    adapter: 'workspace',
    intent: 'edit',
    arguments: { name: 'note', body: 'revised', version },
  });
const assistance = (id, signal) =>
  call(
    agent,
    'runtime_request_assistance',
    { adapter: 'workspace', id, reason: 'manual_review' },
    signal,
  );

async function waitFor(check, expected) {
  const deadline = performance.now() + 1000;
  while (performance.now() < deadline) {
    if (check()) return;
    await delay(1);
  }
  assert.fail('Fixture did not observe ' + expected);
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { existsSync, writeFileSync } from 'node:fs';
import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
const request = ControlRegistry.prototype.requestHandoff;
// Only the regression run parks the first pending retry. Charge all of the
// wait to the real deadline. Leave the independent timeout case untouched.
let nextRetry;
const seen = new Set();
const original = timers.setTimeout;
if (${synchronize}) {
  timers.setTimeout = async (...args) => {
    if (!nextRetry || !args[2]?.signal || args[0] > 10) return original(...args);
    const id = nextRetry;
    nextRetry = undefined;
    writeFileSync(${JSON.stringify(witness)}, id);
    await original(...args);
    const end = performance.now() + 3000;
    while (id === 'aborted' || !existsSync(${JSON.stringify(probeDone)})) {
      if (performance.now() >= end) throw Error('Assistance fixture did not release the retry.');
      await original(5, undefined, args[2]);
    }
  };
  syncBuiltinESMExports();
}
ControlRegistry.prototype.requestHandoff = function (...args) {
  const id = args[2];
  if (!${synchronize}) writeFileSync(${JSON.stringify(witness)}, id);
  try {
    return request.apply(this, args);
  } catch (error) {
    if (${synchronize} && (id === 'help' || id === 'aborted') &&
        !seen.has(id) && error.details?.code === 'HANDOFF_OPERATIONS_PENDING') {
      seen.add(id);
      nextRetry = id;
      // A deadline reached in requestHandoff can skip the retry entirely.
      queueMicrotask(() => { nextRetry = undefined; });
    }
    throw error;
  }
};
`,
  );
  await connect(agent, ['--import', preload]);
  const [{ id }] = registry.list();
  await connect(peer);
  workspace.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const active = edit(1);
  active.catch(() => {});
  await waitFor(() => registry.history(id)[0]?.outcome === 'running', 'the original admission');
  const started = performance.now();
  const handoff = assistance('help');
  handoff.catch(() => {});
  await waitFor(() => existsSync(witness), 'the assistance attempt');
  const [peerRead, status, ...competing] = await Promise.all([
    read(peer),
    call(agent, 'runtime_status', {}),
    ...Array.from({ length: 6 }, () => read(agent)),
  ]);
  assert.equal(JSON.parse(peerRead.content[0].text).body, 'original');
  assert.equal(JSON.parse(status.content[0].text).workspace, 'connected');
  assert.equal(workspace.read('note').version, 1);
  workspace.db.exec('ROLLBACK');
  locked = false;
  if (synchronize) await writeFile(probeDone, '');
  const result = await handoff;
  const handoffMs = performance.now() - started;
  const activeResult = await active;
  assert(!activeResult.isError, activeResult.content[0].text);
  assert.equal(workspace.read('note').version, 2);
  assert.equal(
    registry.history(id).filter((row) => row.intent === 'observe').length,
    requirePriority ? 0 : 6,
  );
  if (requirePriority) {
    assert(
      competing.every((reply) => reply.structuredContent?.code === 'HANDOFF_ADMISSION_PENDING'),
    );
    assert(competing.every((reply) => reply.structuredContent?.mayHaveExecuted === false));
    // The writer's bounded backoff can outlast the 75 ms handoff admission
    // window. A safe refusal is distinct from successful publication below.
    if (result.isError) {
      assert(
        ['RESOURCE_BUSY', 'HANDOFF_OPERATIONS_PENDING'].includes(result.structuredContent?.code),
      );
      assert.equal(result.structuredContent.retrySafe, true);
      assert.equal(result.structuredContent.mayHaveExecuted, false);
      assert.equal(registry.pendingHandoffs().length, 0);
    } else assert.equal(JSON.parse(result.content[0].text).state, 'waiting');
  } else {
    assert(competing.every((reply) => !reply.isError));
    assert.equal(result.structuredContent?.code, 'HANDOFF_OPERATIONS_PENDING');
  }
  // Once the original action has settled, the exact same request ID must
  // publish successfully. A refusal above never counts as a handoff.
  const published = await assistance('help');
  assert(!published.isError, published.content[0].text);
  assert.equal(JSON.parse(published.content[0].text).state, 'waiting');
  assert.equal(workspace.read('note').version, 2);
  assert.equal(
    registry.history(id).filter((row) => row.intent === 'observe').length,
    requirePriority ? 0 : 6,
  );
  assert.equal(registry.pendingHandoffs().length, 1);
  assert((await edit(2)).isError);
  registry.decideHandoff(id, 'help', 'take');
  registry.decideHandoff(id, 'help', 'handback');
  assert.equal(JSON.parse((await read(agent)).content[0].text).version, 2);
  let timeoutMs;
  if (requirePriority) {
    workspace.db.exec('BEGIN IMMEDIATE');
    locked = true;
    const slow = edit(2);
    slow.catch(() => {});
    await waitFor(() => registry.history(id)[0]?.outcome === 'running', 'the slow edit admission');
    const timeoutStarted = performance.now();
    const timedOut = await assistance('slow');
    timeoutMs = performance.now() - timeoutStarted;
    assert.equal(timedOut.structuredContent?.code, 'HANDOFF_OPERATIONS_PENDING');
    assert.equal(timedOut.structuredContent.retrySafe, true);
    assert.equal(JSON.parse((await read(agent)).content[0].text).version, 2);
    assert.deepEqual(registry.pendingHandoffs(), []);

    await rm(witness);
    const controller = new AbortController();
    const aborted = assert.rejects(assistance('aborted', controller.signal));
    await waitFor(() => existsSync(witness), 'the cancellable assistance attempt');
    controller.abort();
    await aborted;
    workspace.db.exec('ROLLBACK');
    locked = false;
    const slowResult = await slow;
    assert(!slowResult.isError, slowResult.content[0].text);
    assert.deepEqual(registry.pendingHandoffs(), []);
    assert.throws(() => registry.handoffStatus(id, 'aborted'), /Unknown assistance request/);
    assert.equal(JSON.parse((await read(agent)).content[0].text).version, 3);
  }
  console.log(
    JSON.stringify({
      synchronizedRetry: synchronize,
      handoffMs,
      publishedOnFirstRequest: !result.isError,
      publishedAfterSettlement: !published.isError,
      competingAdmitted: competing.filter((reply) => !reply.isError).length,
      competingRefused: competing.filter((reply) => reply.isError).length,
      statusAndPeerAvailable: true,
      originalEditVersion: 2,
      ...(requirePriority ? { timeoutMs, gateReleasedOnTimeoutAndAbort: true } : {}),
    }),
  );
} finally {
  if (locked) workspace.db.exec('ROLLBACK');
  await Promise.allSettled([agent.close(), peer.close()]);
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
