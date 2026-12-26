import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const runtime = process.argv.includes('--runtime');
const listings = ['browser', 'shell', 'display'].filter((name) =>
  process.argv.includes('--' + name),
);
const [listing] = listings;
const refused = process.argv.includes('--refuse');
assert(listings.length <= 1 && (!listing || (!runtime && !refused)));
const requireCleanExit = process.argv.includes('--require-clean-exit');
const root = await mkdtemp(join(tmpdir(), 'al-response-pipe-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const preload = join(root, 'response-probe.mjs');
const ready = join(root, 'response-ready');
const release = join(root, 'release');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const peer = new Client({ name: 'response-pipe-peer', version: '1' });
let child, exited;

async function within(promise, message) {
  return Promise.race([
    promise,
    delay(5000, undefined, { ref: false }).then(() => assert.fail(message)),
  ]);
}

async function witness() {
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    try {
      return JSON.parse(await readFile(ready, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await delay(5);
  }
  assert.fail('The response did not reach the output gate.');
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { existsSync, writeFileSync } from 'node:fs';
const write = process.stdout.write;
const wait = new Int32Array(new SharedArrayBuffer(4));
process.stdout.write = function (chunk, ...args) {
  const message = JSON.parse(String(chunk));
  if (message.id === 2) {
    writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ refusal: Boolean(message.error || message.result?.isError) }));
    while (!existsSync(${JSON.stringify(release)})) Atomics.wait(wait, 0, 0, 5);
  }
  return write.call(this, chunk, ...args);
};
`,
  );
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const [{ id: peerId }] = registry.list();
  let adapterArgs;
  if (listing === 'browser') adapterArgs = [join(source, 'src/mcp.js')];
  else if (listing) {
    const { AGENTLANE_TEST_ENGINE: engine, AGENTLANE_TEST_IMAGE: image } = process.env;
    assert(engine && image, 'Supply a disposable engine and pinned fixture image.');
    adapterArgs = [join(source, 'src', `${listing}-mcp.js`), engine, image];
  } else if (runtime) adapterArgs = [join(source, 'src/runtime-mcp.js'), config];
  else
    adapterArgs = [
      join(source, 'src/workspace-mcp.js'),
      directory,
      control,
      registry.start(['workspace']),
    ];
  child = spawn(process.execPath, ['--import', preload, ...adapterArgs], {
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      AGENTLANE_STATE_DIR: root,
      TMPDIR: root,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  exited = once(child, 'close');
  child.stdin.on('error', () => {});
  let diagnostic = '';
  child.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-4096);
  });
  const messages = createInterface({ input: child.stdout });
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const hello = once(messages, 'line');
  send({
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'fixture', version: '1' },
    },
  });
  const [response] = await within(
    Promise.race([
      hello,
      exited.then(([code, signal]) =>
        assert.fail(`The adapter exited before initialization (${code ?? signal}). ${diagnostic}`),
      ),
    ]),
    'The adapter did not initialize.',
  );
  assert.equal(JSON.parse(response).id, 1);
  send({ method: 'notifications/initialized' });
  const owner = registry.list().find(({ id }) => id !== peerId);
  if (!listing) assert(owner);
  if (refused) registry.set(owner.id, 'paused');
  const edit = { name: 'note', version: 1, body: 'committed' };
  if (refused && !runtime) workspace.setReview(true);
  if (listing) send({ id: 2, method: 'tools/list' });
  else
    send({
      id: 2,
      method: 'tools/call',
      params: runtime
        ? {
            name: 'runtime_execute',
            arguments: { adapter: 'workspace', intent: 'edit', arguments: edit },
          }
        : { name: 'workspace_edit', arguments: edit },
    });
  assert.equal((await witness()).refusal, refused);
  const expectedVersion = listing || refused ? 1 : 2;
  assert.equal(workspace.read('note').version, expectedVersion);
  child.stdout.destroy();
  const broken = performance.now();
  await writeFile(release, 'deliver to the closed pipe');
  const [code, signal] = await within(
    exited,
    'The child stayed alive after its response pipe closed.',
  );
  const exitMs = performance.now() - broken;
  const uncaughtPipe = /Unhandled 'error' event|Error: write EPIPE/.test(diagnostic);
  assert.equal(signal, null);
  assert.equal(code, requireCleanExit ? 0 : 1);
  assert.equal(uncaughtPipe, !requireCleanExit);
  const outcome = runtime ? registry.history(owner.id)[0]?.outcome : undefined;
  const controlState = runtime ? registry.controlState(owner.id) : undefined;
  if (runtime) {
    assert.equal(outcome, refused ? 'operator pause' : 'acknowledged');
    assert.equal(controlState, requireCleanExit ? 'closed' : refused ? 'paused' : 'enabled');
  }
  const observed = await peer.callTool({
    name: 'runtime_execute',
    arguments: {
      adapter: 'workspace',
      intent: 'observe',
      arguments: { name: 'note' },
    },
  });
  assert(!observed.isError, observed.content[0]?.text);
  const version = JSON.parse(observed.content[0].text).version;
  assert.equal(version, expectedVersion);
  assert.equal(registry.controlState(peerId), 'enabled');
  console.log(
    JSON.stringify({
      runtime,
      listing,
      refused,
      code,
      uncaughtPipe,
      exitMs,
      version,
      outcome,
      controlState,
      peerRead: true,
    }),
  );
} finally {
  await writeFile(release, 'cleanup');
  if (child?.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await exited?.catch(() => {});
  await peer.close();
  registry.close();
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
