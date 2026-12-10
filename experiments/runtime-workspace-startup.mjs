import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireReadiness = process.argv.includes('--require-readiness');
const root = await mkdtemp(join(tmpdir(), 'al-runtime-startup-'));
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
new WorkspaceJobs(workspace);
const fixture = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
let rig, client, locked;

async function connect() {
  client = new Client({ name: 'workspace-startup-fixture', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(source, 'src/runtime-mcp.js'), config],
    env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    stderr: 'ignore',
  });
  await client.connect(transport, { timeout: 6000 });
  const result = await client.callTool({ name: 'runtime_status' });
  assert(!result.isError, result.content[0]?.text);
  return JSON.parse(result.content[0].text);
}

async function execute(adapter, intent, args = {}) {
  const result = await client.callTool({
    name: 'runtime_execute',
    arguments: { adapter, intent, arguments: args },
  });
  assert(!result.isError, result.content[0]?.text);
  return result.structuredContent ?? JSON.parse(result.content[0].text);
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
  await rig.human.locator('input').fill('human draft');
  await writeFile(config, JSON.stringify({ workspace: directory, browser: true }), { mode: 0o600 });

  workspace.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const started = performance.now();
  const status = await connect();
  const runtimeReadyMs = performance.now() - started;
  assert.equal(status.browser, 'connected');
  assert.equal(status.workspace, requireReadiness ? 'connected' : 'unavailable');
  await execute('browser', 'open', { url: origin + '/agent' });
  await rig.ready();
  const browserPageReadyMs = performance.now() - started;
  const observedVersion =
    status.workspace === 'connected'
      ? (await execute('workspace', 'observe', { name: 'note' })).version
      : null;
  assert.equal(observedVersion, requireReadiness ? 1 : null);
  assert.equal(await rig.human.locator('input').inputValue(), 'human draft');
  await execute('browser', 'close');

  workspace.db.exec('ROLLBACK');
  locked = false;
  if (status.workspace === 'unavailable') {
    await client.close();
    const reconnected = await connect();
    assert.equal(reconnected.workspace, 'connected');
  }
  assert.equal(
    (await execute('workspace', 'edit', { name: 'note', version: 1, body: 'edited' })).version,
    2,
  );
  assert.deepEqual({ ...workspace.read('note') }, { body: 'edited', version: 2 });
  console.log(
    JSON.stringify({
      runtimeReadyMs,
      browserPageReadyMs,
      workspaceStatusUnderLock: status.workspace,
      observedVersionUnderLock: observedVersion,
      sameConnectionAfterUnlock: status.workspace === 'connected',
      finalVersion: 2,
      syntheticHumanDraftPreserved: true,
    }),
  );
} finally {
  if (locked) workspace.db.exec('ROLLBACK');
  await client?.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
