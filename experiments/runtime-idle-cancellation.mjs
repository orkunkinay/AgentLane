import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const fallback = process.argv.includes('--fallback');
const peerCount = process.argv.includes('--contention') ? 6 : 1;
const root = await mkdtemp(join(tmpdir(), 'al-idle-cancel-'));
const control = join(root, 'control');
const workspace = join(root, 'workspace');
const config = join(root, 'runtime.json');
const sentinel = join(root, 'sentinel');
const wakeup = join(control, 'cancel-wakeup');
const preload = join(root, 'observe-control.mjs');
const trace = join(root, 'reads');
const registry = new ControlRegistry(control, true);
const clients = [];
const state = (id) => registry.list().find((entry) => entry.id === id);
async function connect(name) {
  const known = new Set(registry.list().map(({ id }) => id));
  const client = new Client({ name, version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, 'src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const added = registry.list().find(({ id }) => !known.has(id));
  assert(added);
  return { client, id: added.id };
}

try {
  await writeFile(
    preload,
    `
import { appendFileSync } from 'node:fs';
import { ControlRegistry } from ${JSON.stringify(import.meta.resolve('../src/control-registry.js'))};
const read = ControlRegistry.prototype.controlState;
ControlRegistry.prototype.controlState = function (id) {
  const result = read.call(this, id);
  appendFileSync(${JSON.stringify(trace)}, String(result) + '\\n');
  return result;
};
`,
    { mode: 0o600 },
  );
  if (fallback) {
    await writeFile(sentinel, 'fixture data', { mode: 0o600 });
    await symlink(sentinel, wakeup);
  }
  new Workspace(workspace, [{ name: 'note', body: 'synthetic' }]).close();
  await writeFile(config, JSON.stringify({ control, workspace }), { mode: 0o600 });
  const owner = await connect('idle-cancel-owner');
  const peers = [];
  for (let i = 0; i < peerCount; i++) peers.push(await connect('idle-cancel-peer-' + i));

  const firstSeen = state(owner.id).seen;
  if (!fallback && process.argv.includes('--spurious')) await writeFile(wakeup, 'fixture wake');
  const readCount = async () =>
    (await readFile(trace, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  const deadline = performance.now() + 4500;
  while (state(owner.id).seen === firstSeen && performance.now() < deadline) await delay(10);
  assert.notEqual(state(owner.id).seen, firstSeen, 'Expected an independent idle heartbeat.');
  assert.deepEqual(registry.history(owner.id), []);
  assert.equal(registry.controlState(owner.id), 'enabled');
  const controlReadsBeforeCancel = await readCount();
  const closed = new Promise((resolve) => {
    owner.client.onclose = () => resolve(performance.now());
  });
  const started = performance.now();
  registry.set(owner.id, 'cancelled');
  const published = performance.now();
  const end = await Promise.race([closed, delay(4500, null, { ref: false })]);
  assert(end !== null, 'Cancelled runtime stayed connected.');
  assert.equal(registry.controlState(owner.id), 'cancelled');
  for (const peer of peers) assert.equal(registry.controlState(peer.id), 'enabled');
  const afterCancelReads = await readCount();
  const results = await Promise.all(
    peers.map(({ client }) =>
      client.callTool({
        name: 'runtime_execute',
        arguments: {
          adapter: 'workspace',
          intent: 'observe',
          arguments: { name: 'note' },
        },
      }),
    ),
  );
  for (const result of results) assert.equal(JSON.parse(result.content[0].text).body, 'synthetic');
  if (fallback) assert.equal(await readFile(sentinel, 'utf8'), 'fixture data');
  console.log(
    JSON.stringify({
      fallback,
      publishMs: published - started,
      idleDisconnectMs: end - published,
      controlReadsBeforeCancel,
      controlReadsAfterCancel: afterCancelReads - controlReadsBeforeCancel,
      peersReadSucceeded: results.length,
    }),
  );
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  registry.close();
  await rm(root, { recursive: true, force: true });
}
