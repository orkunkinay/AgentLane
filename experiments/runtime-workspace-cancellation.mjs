import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { editorBinary } from '../src/appkit-editor.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

assert(existsSync(editorBinary), 'Build the offscreen AppKit editor first.');
const mode = process.argv[2] ?? 'operator';
assert(['operator', 'eof', 'lost-ack', 'contention'].includes(mode));
const root = await mkdtemp(join(tmpdir(), 'al-runtime-cancel-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const router = join(root, 'router.mjs');
const adapter = join(root, 'adapter.mjs');
const reached = join(root, 'reached');
const released = join(root, 'released');
const cancelled = join(root, 'cancelled');
const adapterEof = join(root, 'adapter-eof');
const poll = join(root, 'poll');
const commitLocked = join(root, 'commit-locked');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'synthetic workspace' }]);
const client = new Client({ name: 'runtime-cancellation-fixture', version: '1' });
const peer = new Client({ name: 'runtime-cancellation-peer', version: '1' });
let readerActive = false;
async function marker(path) {
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    const value = await readFile(path, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (value?.length) return Number(value);
    await delay(2);
  }
  assert.fail('Missing runtime witness ' + path);
}
const call = (intent, arguments_) =>
  client.callTool({
    name: 'runtime_execute',
    arguments: { adapter: 'workspace', intent, arguments: arguments_ },
  });

try {
  await writeFile(config, JSON.stringify({ control, workspace: directory }), { mode: 0o600 });
  await writeFile(
    router,
    `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
import { ControlRegistry } from ${JSON.stringify(import.meta.resolve('../src/control-registry.js'))};
const launch = child.spawn;
child.spawn = (command, args, options) => launch(command,
  args?.[0]?.endsWith('/workspace-mcp.js') ? ['--import', ${JSON.stringify(adapter)}, ...args] : args,
  options);
syncBuiltinESMExports();
const controlState = ControlRegistry.prototype.controlState;
const begin = ControlRegistry.prototype.begin;
const finish = ControlRegistry.prototype.finish;
let heldAction, settled = false;
ControlRegistry.prototype.begin = function (agent, adapter, intent) {
  const action = begin.call(this, agent, adapter, intent);
  if (intent === 'editorInput') heldAction = action;
  return action;
};
ControlRegistry.prototype.finish = function (action, start, outcome) {
  if (action === heldAction) settled = true;
  return finish.call(this, action, start, outcome);
};
ControlRegistry.prototype.controlState = function (id) {
  const state = controlState.call(this, id);
  if (state === 'enabled') writeFileSync(${JSON.stringify(poll)}, String(Date.now()));
  // Exercise the commit fence independently of router cancellation delivery.
  if (${JSON.stringify(mode)} === 'operator' && state === 'cancelled' && !settled) return 'enabled';
  return state;
};
`,
  );
  await writeFile(
    adapter,
    `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { AppKitEditor } from ${JSON.stringify(import.meta.resolve('../src/appkit-editor.js'))};
import { ControlRegistry } from ${JSON.stringify(import.meta.resolve('../src/control-registry.js'))};
const write = (path) => writeFileSync(path, String(Date.now()));
process.stdin.once('end', () => write(${JSON.stringify(adapterEof)}));
if (${JSON.stringify(mode)} === 'contention') {
  const lock = ControlRegistry.prototype.lockActiveConnection;
  ControlRegistry.prototype.lockActiveConnection = function (identity) {
    const unlock = lock.call(this, identity);
    write(${JSON.stringify(commitLocked)});
    return unlock;
  };
}
async function hold(signal) {
  signal.addEventListener('abort', () => write(${JSON.stringify(cancelled)}), { once: true });
  write(${JSON.stringify(reached)});
  const deadline = performance.now() + 3500;
  while (!existsSync(${JSON.stringify(released)}) && performance.now() < deadline) await delay(2);
}
const render = AppKitEditor.prototype.render;
const input = AppKitEditor.prototype.input;
if (${JSON.stringify(mode)} === 'lost-ack') {
  AppKitEditor.prototype.input = async function (args, generation, signal) {
    const result = await input.call(this, args, generation, signal);
    await hold(signal);
    return result;
  };
} else {
  AppKitEditor.prototype.render = async function (request, signal) {
    const result = await render.call(this, request, signal);
    if (request.action === 'insert') await hold(signal);
    return result;
  };
}
`,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', router, 'src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const [{ id }] = registry.list();
  let view;
  for (const wait of [0, 250, 500, 1000]) {
    if (wait) await delay(wait);
    view = await call('editorView', { name: 'note' });
    if (
      view.structuredContent?.code !== 'RESOURCE_BUSY' ||
      view.structuredContent?.retrySafe !== true
    )
      break;
  }
  assert(!view.isError, view.content[0].text);
  const { frame } = JSON.parse(view.content[1].text);
  const result = call('editorInput', { action: 'insert', frame, text: 'edited ' }).then(
    (value) => !value.isError,
    () => false,
  );
  await marker(reached);
  assert.equal(workspace.read('note').version, mode === 'lost-ack' ? 2 : 1);
  // Align operator cases with the start of the existing fallback interval.
  if (mode !== 'eof') await marker(poll);
  const closed = new Promise((resolve) => {
    client.onclose = resolve;
  });
  const start = Date.now();
  let closing;
  let cancellationMs;
  if (mode === 'contention') {
    workspace.db.exec('BEGIN');
    readerActive = true;
    workspace.read('note');
    await writeFile(released, '');
    await marker(commitLocked);
    const lockStart = performance.now();
    let cancellationError;
    try {
      registry.set(id, 'cancelled');
    } catch (error) {
      cancellationError = error;
    }
    cancellationMs = performance.now() - lockStart;
    console.log(
      JSON.stringify({ mode, cancellationMs, cancellationError: cancellationError?.message }),
    );
    workspace.db.exec('ROLLBACK');
    readerActive = false;
    if (cancellationError) throw cancellationError;
  } else {
    if (mode === 'eof') closing = client.close();
    else registry.set(id, 'cancelled');
    if (mode === 'operator') await delay(30);
    else await marker(cancelled);
    await writeFile(released, '');
  }
  const acknowledged = await result;
  await Promise.race([
    closing ?? closed,
    delay(4500, undefined, { ref: false }).then(() => assert.fail('Runtime did not close.')),
  ]);
  const details = {
    mode,
    committed: workspace.read('note').version === 2,
    acknowledged,
    outcome: registry.history(id).find(({ intent }) => intent === 'editorInput')?.outcome,
    control: registry.controlState(id),
    adapterEofMs: (await marker(adapterEof)) - start,
    abortMs: existsSync(cancelled) ? (await marker(cancelled)) - start : null,
  };
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const peerResult = await peer.callTool({
    name: 'runtime_execute',
    arguments: {
      adapter: 'workspace',
      intent: 'edit',
      arguments: { name: 'note', version: details.committed ? 2 : 1, body: 'peer edited' },
    },
  });
  assert(!peerResult.isError, peerResult.content[0].text);
  assert.equal(workspace.read('note').body, 'peer edited');
  console.log(JSON.stringify({ ...details, peerEdited: true }));
  assert.equal(details.committed, mode === 'lost-ack');
  assert.equal(details.acknowledged, false);
  assert.equal(
    details.outcome,
    mode === 'operator'
      ? 'operator cancellation'
      : mode === 'contention'
        ? 'resource refusal'
        : 'unknown',
  );
} finally {
  if (readerActive) workspace.db.exec('ROLLBACK');
  await writeFile(released, '');
  await Promise.allSettled([client.close(), peer.close()]);
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
