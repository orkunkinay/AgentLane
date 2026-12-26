import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace, sqliteBusy } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireReceipt = process.argv.includes('--require-receipt');
const root = await mkdtemp(join(tmpdir(), 'al-runtime-capacity-'));
const documents = join(root, 'workspace');
const control = join(root, 'control');
const config = join(root, 'runtime.json');
const preload = join(root, 'defer-receipts.mjs');
const release = join(root, 'release');
const receiptWitness = join(root, 'receipt-');
const names = Array.from({ length: 9 }, (_, index) => 'note-' + index);
const workspace = new Workspace(
  documents,
  names.map((name) => ({ name, body: 'original' })),
);
const registry = new ControlRegistry(control, true);
const agent = new Client({ name: 'saturated-agent', version: '1' });
const peer = new Client({ name: 'workspace-peer', version: '1' });
const edits = [];

async function connect(client, defer = []) {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [...defer, join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
      stderr: 'pipe',
    }),
  );
}

function call(client, intent, arguments_) {
  return client.callTool(
    { name: 'runtime_execute', arguments: { adapter: 'workspace', intent, arguments: arguments_ } },
    undefined,
    { timeout: 4000 },
  );
}

const edit = (name) => call(agent, 'edit', { name, body: 'revised', version: 1 });

async function waitFor(check, witness = 'runtime admission') {
  const deadline = performance.now() + 1100;
  while (performance.now() < deadline) {
    try {
      if (check()) return;
    } catch (error) {
      if (!sqliteBusy(error)) throw error;
    }
    await delay(2);
  }
  assert.fail('Runtime capacity fixture did not observe ' + witness + '.');
}

try {
  await writeFile(config, JSON.stringify({ workspace: documents, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))};
const callTool = Client.prototype.callTool;
Client.prototype.callTool = async function (request, ...args) {
  const reply = await callTool.call(this, request, ...args);
  if (request.name === 'workspace_edit' && !reply.isError) {
    writeFileSync(${JSON.stringify(receiptWitness)} + request.arguments.name, '');
    const deadline = performance.now() + 4000;
    while (!existsSync(${JSON.stringify(release)}) && performance.now() < deadline) await delay(2);
    if (!existsSync(${JSON.stringify(release)})) throw Error('Receipt release witness did not appear.');
  }
  return reply;
};
`,
  );
  await Promise.all([connect(agent, ['--import', preload]), connect(peer)]);
  await waitFor(() => registry.list().length === 2);

  for (const name of names.slice(0, 8)) {
    const pending = edit(name);
    edits.push(pending);
    await Promise.race([
      waitFor(() => existsSync(receiptWitness + name), 'the edit of ' + name),
      pending.then((result) =>
        assert.fail('The edit of ' + name + ' replied before release: ' + result.content[0].text),
      ),
    ]);
  }
  const drained = Promise.all(edits);
  drained.catch(() => {});
  // Registration order is arbitrary. Only the edited connection can hold
  // eight admitted operations while their workspace receipts are withheld.
  const saturatedConnections = registry
    .list()
    .filter(
      ({ id }) => registry.history(id).filter((row) => row.outcome === 'running').length === 8,
    );
  assert.equal(saturatedConnections.length, 1);
  const [{ id }] = saturatedConnections;
  assert(names.slice(0, 8).every((name) => workspace.read(name).version === 2));

  const started = performance.now();
  const [ninth, status, observed] = await Promise.all([
    edit(names[8]),
    agent.callTool({ name: 'runtime_status' }),
    call(peer, 'observe', { name: names[0] }),
  ]);
  const saturatedProbeMs = performance.now() - started;
  assert(ninth.isError);
  assert.match(ninth.content[0].text, /Runtime in-flight limit reached/);
  if (requireReceipt) {
    assert.equal(ninth.structuredContent?.code, 'RUNTIME_CAPACITY');
    assert.equal(ninth.structuredContent.mayHaveExecuted, false);
    assert.equal(ninth.structuredContent.retrySafe, true);
  }
  assert.equal(JSON.parse(status.content[0].text).workspace, 'connected');
  assert.equal(JSON.parse(observed.content[0].text).body, 'revised');
  const saturated = registry.history(id);
  assert.equal(saturated.length, 8);
  assert(saturated.every((row) => row.outcome === 'running'));
  assert.equal(workspace.read(names[8]).version, 1);

  const released = performance.now();
  await writeFile(release, '');
  for (const result of await drained) assert(!result.isError, result.content[0].text);
  const drainMs = performance.now() - released;
  assert.equal(workspace.read(names[8]).version, 1);
  assert(!(await edit(names[8])).isError);
  assert(names.every((name) => workspace.read(name).version === 2));
  assert.deepEqual(
    registry.history(id).map((row) => row.outcome),
    Array(9).fill('acknowledged'),
  );
  console.log(
    JSON.stringify({
      code: ninth.structuredContent?.code ?? null,
      mayHaveExecuted: ninth.structuredContent?.mayHaveExecuted ?? null,
      runningDuringProbe: saturated.length,
      saturatedProbeMs,
      drainMs,
      peerObservedWhileSaturated: true,
      localStatusWhileSaturated: true,
      admittedEffectsBeforeRelease: 8,
      refusedEffectsBeforeRetry: 0,
      effectsAfterRecovery: names.length,
    }),
  );
} finally {
  await writeFile(release, '');
  await Promise.allSettled([agent.close(), peer.close(), ...edits]);
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
