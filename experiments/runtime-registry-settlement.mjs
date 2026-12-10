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
const requireSettlement = process.argv.includes('--require-settlement');
const eof = process.argv.includes('--eof');
assert(!eof || requireSettlement);
const root = await mkdtemp(join(tmpdir(), 'al-registry-settlement-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const preload = join(root, 'router-probe.mjs');
const replied = join(root, 'adapter-replied');
const release = join(root, 'release-reply');
const settling = join(root, 'settlement-attempt');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const client = new Client({ name: 'registry-settlement-fixture', version: '1' });
let locked;

async function hasMarker(path) {
  return access(path).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
}

async function waitForMarker(path) {
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    if (await hasMarker(path)) return;
    await delay(5);
  }
  assert.fail('A runtime settlement witness did not arrive.');
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))};
import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
const callTool = Client.prototype.callTool;
Client.prototype.callTool = async function (request, ...args) {
  const reply = await callTool.call(this, request, ...args);
  if (request.name === 'workspace_edit' && request.arguments.version === 1) {
    writeFileSync(${JSON.stringify(replied)}, 'adapter replied');
    while (!existsSync(${JSON.stringify(release)})) await delay(5);
  }
  return reply;
};
const finish = ControlRegistry.prototype.finish;
ControlRegistry.prototype.finish = function (...args) {
  if (!existsSync(${JSON.stringify(settling)})) writeFileSync(${JSON.stringify(settling)}, 'started settling');
  return finish.apply(this, args);
};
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
  let completion;
  const reply = client
    .callTool(
      {
        name: 'runtime_execute',
        arguments: {
          adapter: 'workspace',
          intent: 'edit',
          arguments: { name: 'note', version: 1, body: 'committed' },
        },
      },
      undefined,
      { timeout: 18000 },
    )
    .then(
      (result) => {
        completion = performance.now();
        return result;
      },
      (error) => ({ error }),
    );
  await waitForMarker(replied);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'committed', version: 2 });
  registry.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const releaseStarted = performance.now();
  await writeFile(release, 'let the runtime consume the adapter result');
  await waitForMarker(settling);
  const statusStarted = performance.now();
  const status = client.callTool({ name: 'runtime_status' }, undefined, { timeout: 16000 }).then(
    (result) => ({ result, latency: performance.now() - statusStarted }),
    (error) => ({ error }),
  );
  let disconnect;
  if (eof) {
    await status;
    disconnect = client.close();
  }
  await delay(eof ? 300 : 8000);
  assert.equal(registry.history(id)[0]?.outcome, 'running');
  const replyBeforeUnlock = completion !== undefined;
  const unlockedAt = performance.now();
  if (requireSettlement && !eof) registry.set(id, 'paused');
  registry.db.exec('COMMIT');
  locked = false;
  const result = await reply;
  if (eof) await disconnect;
  else assert.ifError(result.error);
  const localStatus = await status;
  assert.ifError(localStatus.error);
  assert.deepEqual(JSON.parse(localStatus.result.content[0].text), { workspace: 'connected' });
  const history = registry.history(id)[0];
  if (eof) {
    assert.equal(history.outcome, 'acknowledged');
    assert.equal(registry.controlState(id), 'closed');
  } else if (requireSettlement) {
    assert.equal(replyBeforeUnlock, false);
    assert(localStatus.latency < 750);
    assert(!result.isError, result.content[0]?.text);
    assert.equal(JSON.parse(result.content[0].text).version, 2);
    assert.equal(history.outcome, 'acknowledged');
    assert(history.elapsed < 750, 'Execution time included the history write backlog.');
    const next = await client.callTool({
      name: 'runtime_execute',
      arguments: {
        adapter: 'workspace',
        intent: 'edit',
        arguments: {
          name: 'note',
          version: 2,
          body: 'paused edit',
        },
      },
    });
    assert(next.isError);
    assert.match(next.content[0].text, /suspended by operator/i);
    assert.equal(registry.history(id)[0]?.outcome, 'operator pause');
    registry.set(id, 'enabled');
    assert.equal(
      registry.requestHandoff(id, 'workspace', 'handoff', 'manual_review').state,
      'waiting',
    );
  } else {
    assert(replyBeforeUnlock);
    assert(localStatus.latency > 750);
    assert(result.isError);
    assert.equal(history.outcome, 'running');
    assert.throws(
      () => registry.requestHandoff(id, 'workspace', 'handoff', 'manual_review'),
      /outstanding/,
    );
  }
  assert.deepEqual({ ...workspace.read('note') }, { body: 'committed', version: 2 });
  console.log(
    JSON.stringify({
      elapsedUntilReplyMs: completion === undefined ? null : completion - releaseStarted,
      replyRelativeToUnlockMs: completion === undefined ? null : completion - unlockedAt,
      statusMs: localStatus.latency,
      replyBeforeUnlock,
      historyOutcome: history.outcome,
      recordedExecutionMs: history.elapsed,
      handoffAccepted: !eof && history.outcome === 'acknowledged',
      eof,
      finalVersion: 2,
    }),
  );
} finally {
  if (locked) registry.db.exec('ROLLBACK');
  await writeFile(release, 'cleanup');
  await client.close();
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
