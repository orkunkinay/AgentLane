import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const exclusive = process.argv.includes('--exclusive');
const requireResponsive = process.argv.includes('--require-responsive');
const peerBurst = process.argv.includes('--peers');
const cancelPending = process.argv.includes('--cancel-pending');
assert(!cancelPending || requireResponsive);
const root = await mkdtemp(join(tmpdir(), 'al-handoff-lock-'));
const directory = join(root, 'workspace');
const control = join(root, 'control');
const config = join(root, 'runtime.json');
const preload = join(root, 'registry-probe.mjs');
const writing = join(root, 'request-entered');
const reading = join(root, 'status-entered');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const client = new Client({ name: 'handoff-contention-fixture', version: '1' });
const peers = [];
let locked;

function call(name, args = {}, signal) {
  return client.callTool({ name, arguments: args }, undefined, { timeout: 12000, signal });
}

function request(id = 'handoff', signal) {
  return call(
    'runtime_request_assistance',
    { adapter: 'workspace', id, reason: 'manual_review' },
    signal,
  );
}

function handoffStatus() {
  return call('runtime_assistance_status', { id: 'handoff' });
}

function value(reply) {
  assert(!reply.isError, reply.content[0]?.text);
  return JSON.parse(reply.content[0].text);
}

function busy(reply) {
  assert(reply.isError);
  if (requireResponsive) {
    assert.equal(reply.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(reply.structuredContent?.retrySafe, true);
    assert.equal(reply.structuredContent?.mayHaveExecuted, false);
  } else assert.match(reply.content[0].text, /database is locked/i);
}

async function waitForMarker(path) {
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    try {
      await access(path);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(5);
  }
  assert.fail('The runtime did not enter the selected registry operation.');
}

async function measureWhileLocked(marker, act) {
  const started = performance.now();
  const operation = act().then(
    (reply) => ({ reply, operationMs: performance.now() - started }),
    (error) => ({ error }),
  );
  await waitForMarker(marker);
  const statusStarted = performance.now();
  assert.deepEqual(value(await call('runtime_status')), { workspace: 'connected' });
  const runtimeStatusMs = performance.now() - statusStarted;
  const { reply, operationMs, error } = await operation;
  assert.ifError(error);
  if (requireResponsive) assert(runtimeStatusMs < 750);
  return { reply, operationMs, runtimeStatusMs };
}

function lock() {
  registry.db.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE');
  locked = true;
}

function unlock() {
  registry.db.exec('COMMIT');
  locked = false;
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { writeFileSync } from 'node:fs';
import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
for (const [method, path] of Object.entries(${JSON.stringify({ requestHandoff: writing, handoffStatus: reading })})) {
  const original = ControlRegistry.prototype[method];
  ControlRegistry.prototype[method] = function (...args) {
    writeFileSync(path, 'entered');
    return original.apply(this, args);
  };
}
`,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const [{ id }] = registry.list();
  if (cancelPending) {
    lock();
    const started = performance.now();
    const controller = new AbortController();
    const failed = assert.rejects(request('aborted', controller.signal));
    await waitForMarker(writing);
    controller.abort();
    await failed;
    value(await call('runtime_status'));
    unlock();
    assert(
      performance.now() - started < 75,
      'The lock must clear before the retry window expires.',
    );
    await delay(100);
    assert.deepEqual(registry.pendingHandoffs(), []);
    await rm(writing);
  }
  lock();
  const attempted = await measureWhileLocked(writing, request);
  busy(attempted.reply);
  if (!requireResponsive) assert(attempted.runtimeStatusMs > 750);
  assert.deepEqual(registry.pendingHandoffs(), []);
  unlock();

  assert.equal(value(await request()).state, 'waiting');
  assert.equal(value(await request()).state, 'waiting');
  assert.equal(registry.pendingHandoffs().length, 1);
  await rm(reading);
  lock();
  assert.equal(registry.decideHandoff(id, 'handoff', 'take').state, 'human_control');
  assert.equal(registry.decideHandoff(id, 'handoff', 'handback').state, 'returned');
  const lookup = await measureWhileLocked(reading, handoffStatus);
  if (exclusive) busy(lookup.reply);
  else assert.equal(value(lookup.reply).state, 'waiting');
  if (exclusive && !requireResponsive) assert(lookup.runtimeStatusMs > 750);
  unlock();

  assert.equal(value(await handoffStatus()).state, 'returned');
  assert.equal(value(await request()).state, 'returned');
  for (const action of ['take', 'handback'])
    assert.throws(() => registry.decideHandoff(id, 'handoff', action), /state changed/);
  registry.set(id, 'paused');
  assert((await request('new-request')).isError);
  registry.set(id, 'enabled');
  assert.deepEqual(registry.pendingHandoffs(), []);
  assert.equal(registry.attentionSummary().requests.returned, 1);
  const observation = value(
    await call('runtime_execute', {
      adapter: 'workspace',
      intent: 'observe',
      arguments: { name: 'note' },
    }),
  );
  assert.equal(observation.version, 1);
  let peerBurstResult;
  if (peerBurst) {
    for (let i = 0; i < 6; i++) {
      const peer = new Client({ name: 'handoff-peer', version: '1' });
      peers.push(peer);
      await peer.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(source, 'src/runtime-mcp.js'), config],
          env: { AGENTLANE_STATE_DIR: root },
        }),
      );
    }
    const results = await Promise.all(
      peers.map((peer) =>
        peer.callTool({
          name: 'runtime_request_assistance',
          arguments: { adapter: 'workspace', id: 'peer-check', reason: 'manual_review' },
        }),
      ),
    );
    const requested = results.filter((reply) => !reply.isError).length;
    const busy = results.filter(
      (reply) => reply.structuredContent?.code === 'RESOURCE_BUSY',
    ).length;
    assert.equal(requested + busy, peers.length);
    assert.equal(registry.pendingHandoffs().length, requested);
    assert.equal(requested, peers.length);
    peerBurstResult = { requested, busy };
  }
  console.log(
    JSON.stringify({
      lock: exclusive ? 'exclusive' : 'reserved',
      requestMs: attempted.operationMs,
      requestRuntimeStatusMs: attempted.runtimeStatusMs,
      lookupMs: lookup.operationMs,
      lookupRuntimeStatusMs: lookup.runtimeStatusMs,
      lookupUnderLock: exclusive ? 'refused' : 'waiting',
      refusalCode: attempted.reply.structuredContent?.code ?? null,
      handoffRows: 1,
      returned: true,
      staleDecisionsRefused: true,
      finalVersion: observation.version,
      peerBurst: peerBurstResult,
      cancelledBeforePublication: cancelPending || undefined,
    }),
  );
} finally {
  if (locked) registry.db.exec('ROLLBACK');
  await Promise.allSettled(peers.map((peer) => peer.close()));
  await client.close();
  registry.close();
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
