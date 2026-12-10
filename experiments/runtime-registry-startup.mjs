import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireStatus = process.argv.includes('--require-status');
const exclusive = process.argv.includes('--exclusive');
const disconnect = process.argv.includes('--disconnect');
assert(!disconnect || requireStatus);
const root = await mkdtemp(join(tmpdir(), 'al-registry-startup-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const preload = join(root, 'dispatch-probe.mjs');
const dispatch = join(root, 'edit-dispatched');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const client = new Client({ name: 'registry-startup-fixture', version: '1' });
let locked;

async function status() {
  const reply = await client.callTool({ name: 'runtime_status' });
  assert(!reply.isError, reply.content[0]?.text);
  return JSON.parse(reply.content[0].text);
}

function edit(body) {
  return client.callTool({
    name: 'runtime_execute',
    arguments: {
      adapter: 'workspace',
      intent: 'edit',
      arguments: { name: 'note', version: 1, body },
    },
  });
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { writeFileSync } from 'node:fs';
import { Client } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))};
const callTool = Client.prototype.callTool;
Client.prototype.callTool = function (request, ...args) {
  if (request.name === 'workspace_edit') writeFileSync(${JSON.stringify(dispatch)}, 'dispatched');
  return callTool.call(this, request, ...args);
};
`,
  );
  registry.db.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE');
  locked = true;
  const started = performance.now();
  let statusMs, earlyStatus;
  const initial = client
    .connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', preload, join(source, 'src/runtime-mcp.js'), config],
        env: { AGENTLANE_STATE_DIR: root },
      }),
      { timeout: 10000 },
    )
    .then(async () => {
      earlyStatus = await status();
      statusMs = performance.now() - started;
    })
    .then(
      () => ({}),
      (error) => ({ error }),
    );
  const observed = await Promise.race([initial, delay(1300, null, { ref: false })]);
  if (requireStatus) {
    assert(observed, 'Local status did not become available under the registry lock.');
    assert.ifError(observed.error);
    assert.deepEqual(earlyStatus, { workspace: 'connected', control: 'starting' });
    assert.deepEqual(registry.list(), []);
    const capabilities = await client.callTool({ name: 'runtime_capabilities' });
    assert(!capabilities.isError);
    assert.deepEqual(JSON.parse(capabilities.content[0].text), []);
    const withheld = await edit('unauthorized');
    assert.equal(withheld.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(withheld.structuredContent?.mayHaveExecuted, false);
    const assistance = await client.callTool({
      name: 'runtime_request_assistance',
      arguments: {
        adapter: 'workspace',
        id: 'startup',
        reason: 'manual_review',
      },
    });
    assert.equal(assistance.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(workspace.read('note').version, 1);
    if (disconnect) await client.close();
  } else {
    assert.equal(observed, null, 'Baseline unexpectedly served status before releasing the lock.');
  }
  assert.deepEqual(registry.list(), []);
  await assert.rejects(access(dispatch), { code: 'ENOENT' });
  if (!disconnect) await delay(Math.max(0, 1300 - (performance.now() - started)));
  registry.db.exec('ROLLBACK');
  locked = false;
  const unlocked = performance.now();
  let registrationAfterUnlockMs;
  if (disconnect) {
    await delay(300);
    assert.deepEqual(registry.list(), []);
    assert.equal(workspace.read('note').version, 1);
    await assert.rejects(access(dispatch), { code: 'ENOENT' });
  } else {
    assert.ifError((await initial).error);
    while (registry.list().length === 0 && performance.now() - unlocked < 4000) await delay(5);
    const [owner] = registry.list();
    assert.equal(owner?.control, 'enabled');
    registrationAfterUnlockMs = performance.now() - unlocked;
    assert.deepEqual(await status(), { workspace: 'connected' });
    const result = await edit('authorized');
    assert(!result.isError, result.content[0]?.text);
    assert.equal(JSON.parse(result.content[0].text).version, 2);
    await access(dispatch);
    assert.deepEqual({ ...workspace.read('note') }, { body: 'authorized', version: 2 });
    assert.equal(registry.history(owner.id)[0]?.outcome, 'acknowledged');
    await client.close();
    assert.equal(registry.controlState(owner.id), 'closed');
  }
  console.log(
    JSON.stringify({
      lock: exclusive ? 'exclusive' : 'reserved',
      disconnect,
      statusBeforeUnlock: observed !== null,
      statusMs,
      lockMs: unlocked - started,
      registrationAfterUnlockMs,
      durableRecords: registry.list().length,
      finalVersion: workspace.read('note').version,
    }),
  );
} finally {
  if (locked) registry.db.exec('ROLLBACK');
  await client.close();
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
