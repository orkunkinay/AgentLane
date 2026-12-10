import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireResponsive = process.argv.includes('--require-responsive');
const cancelPending = process.argv.includes('--cancel-pending');
assert(!cancelPending || requireResponsive);
const root = await mkdtemp(join(tmpdir(), 'al-registry-contention-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const preload = join(root, 'router-probe.mjs');
const entering = join(root, 'admission');
const heartbeat = join(root, 'heartbeat');
const dispatch = join(root, 'dispatch');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const clients = [];
let locked;

async function exists(path) {
  return access(path).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
}

async function heartbeats() {
  return Number(
    await readFile(heartbeat, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '0';
    }),
  );
}

async function connect() {
  const client = new Client({ name: 'registry-contention-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  return client;
}

function edit(client, body, signal) {
  return client.callTool(
    {
      name: 'runtime_execute',
      arguments: {
        adapter: 'workspace',
        intent: 'edit',
        arguments: { name: 'note', version: 1, body },
      },
    },
    undefined,
    { timeout: 12000, signal },
  );
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { writeFileSync } from 'node:fs';
import { Client } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))};
import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
const begin = ControlRegistry.prototype.begin;
ControlRegistry.prototype.begin = function (...args) {
  writeFileSync(${JSON.stringify(entering)}, 'entered');
  return begin.apply(this, args);
};
const heartbeat = ControlRegistry.prototype.heartbeat;
let attempts = 0;
ControlRegistry.prototype.heartbeat = function (...args) {
  writeFileSync(${JSON.stringify(heartbeat)}, String(++attempts));
  return heartbeat.apply(this, args);
};
const callTool = Client.prototype.callTool;
Client.prototype.callTool = function (request, ...args) {
  if (request.name === 'workspace_edit') writeFileSync(${JSON.stringify(dispatch)}, 'dispatched');
  return callTool.call(this, request, ...args);
};
`,
  );
  const client = await connect();
  const [{ id }] = registry.list();
  let requestCancellationVerified;
  if (cancelPending) {
    registry.db.exec('BEGIN IMMEDIATE');
    locked = true;
    const request = new AbortController();
    const started = performance.now();
    const aborted = assert.rejects(edit(client, 'aborted before admission', request.signal));
    while (performance.now() - started < 70 && !(await exists(entering))) await delay(2);
    assert(await exists(entering), 'The cancellable request did not reach admission.');
    request.abort();
    await aborted;
    const status = await client.callTool({ name: 'runtime_status' });
    assert(!status.isError);
    registry.db.exec('ROLLBACK');
    locked = false;
    assert(performance.now() - started < 75, 'The lock must clear before admission expires.');
    await delay(100);
    assert.equal(await exists(dispatch), false);
    assert.deepEqual(registry.history(id), []);
    assert.equal(workspace.read('note').version, 1);
    await rm(entering);
    requestCancellationVerified = true;
  }
  registry.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const editStarted = performance.now();
  const refused = edit(client, 'must not commit').then(
    (reply) => ({ reply, completed: performance.now() }),
    (error) => ({ error }),
  );
  while (performance.now() - editStarted < 3000 && !(await exists(entering))) await delay(5);
  assert(await exists(entering), 'Edit did not reach the admission boundary.');
  const statusStarted = performance.now();
  const status = await client.callTool({ name: 'runtime_status' }, undefined, { timeout: 12000 });
  const statusMs = performance.now() - statusStarted;
  const { reply, completed, error } = await refused;
  assert.ifError(error);
  assert.deepEqual(JSON.parse(status.content[0].text), { workspace: 'connected' });
  assert(reply.isError);
  if (requireResponsive) {
    assert.equal(reply.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(reply.structuredContent?.retrySafe, true);
    assert.equal(reply.structuredContent?.mayHaveExecuted, false);
    assert(statusMs < 750, 'The registry lock delayed local runtime status.');
  } else {
    assert.match(reply.content[0].text, /database is locked/i);
    assert(statusMs > 750, 'Baseline status did not overlap the admission wait.');
  }
  const previousHeartbeats = await heartbeats();
  const heartbeatDeadline = performance.now() + 7000;
  while (performance.now() < heartbeatDeadline && (await heartbeats()) <= previousHeartbeats)
    await delay(5);
  assert((await heartbeats()) > previousHeartbeats, 'No new heartbeat attempted before unlock.');
  const heartbeatStatusStarted = performance.now();
  const heartbeatStatus = await client.callTool({ name: 'runtime_status' }, undefined, {
    timeout: 12000,
  });
  const heartbeatStatusMs = performance.now() - heartbeatStatusStarted;
  assert.deepEqual(JSON.parse(heartbeatStatus.content[0].text), { workspace: 'connected' });
  if (requireResponsive)
    assert(heartbeatStatusMs < 750, 'A busy heartbeat delayed local runtime status.');
  assert.equal(await exists(dispatch), false);
  assert.deepEqual(registry.history(id), []);
  assert.equal(workspace.read('note').version, 1);

  const closed = new Promise((resolve) => {
    client.onclose = resolve;
  });
  registry.db.exec('ROLLBACK');
  locked = false;
  const cancelStarted = performance.now();
  registry.set(id, 'cancelled');
  const disconnected = await Promise.race([
    closed.then(() => true),
    delay(4500, false, { ref: false }),
  ]);
  assert(disconnected);
  const cancellationMs = performance.now() - cancelStarted;
  assert.equal(registry.controlState(id), 'cancelled');
  assert.equal(workspace.read('note').version, 1);
  const peer = await connect();
  const [{ id: peerId }] = registry.list();
  assert.notEqual(peerId, id);
  const success = await edit(peer, 'peer edit');
  assert(!success.isError, success.content[0]?.text);
  assert(await exists(dispatch));
  assert.deepEqual({ ...workspace.read('note') }, { body: 'peer edit', version: 2 });
  assert.equal(registry.history(peerId)[0]?.outcome, 'acknowledged');
  console.log(
    JSON.stringify({
      editRefusalMs: completed - editStarted,
      statusMs,
      heartbeatStatusMs,
      refusalCode: reply.structuredContent?.code ?? null,
      retrySafe: reply.structuredContent?.retrySafe ?? null,
      dispatchWhileLocked: false,
      historyEntriesForRefusedEdit: 0,
      cancellationMs,
      peerVersion: 2,
      requestCancellationVerified,
    }),
  );
} finally {
  if (locked) registry.db.exec('ROLLBACK');
  await Promise.allSettled(clients.map((client) => client.close()));
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
