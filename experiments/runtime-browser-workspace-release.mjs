import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { createSessionKey } from '../src/session-key.js';
import { Workspace } from '../src/workspace.js';
import { createRig } from './benchmark/rig.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const teardown = process.argv.includes('--shutdown');
const requireShutdownFence = process.argv.includes('--require-shutdown-fence');
const controlLock = process.argv.includes('--control-lock');
const controlTimeout = process.argv.includes('--control-timeout');
const noControl = process.argv.includes('--no-control');
const requireNoLateEdit = process.argv.includes('--require-no-late-edit');
assert(teardown || !requireShutdownFence);
assert(!controlLock || requireShutdownFence);
assert(teardown || (!controlTimeout && !noControl && !requireNoLateEdit));
assert(!controlTimeout || (!noControl && !controlLock && !requireShutdownFence));
assert(!noControl || !requireShutdownFence);
const root = await mkdtemp(join(tmpdir(), 'al-runtime-release-'));
const directory = join(root, 'workspace');
const control = join(root, 'control');
const router = join(root, 'router.mjs');
const adapter = join(root, 'adapter.mjs');
const configuration = join(root, 'runtime.json');
const sessionFile = join(root, 'browser-owner.json');
const reached = join(root, 'before-transaction');
const eof = join(root, 'runtime-eof');
const workspace = new Workspace(directory, [{ name: 'draft.txt', body: 'first revision' }]);
const registry = noControl ? null : new ControlRegistry(control, true);
const fixture = createServer((request, response) => {
  if (request.url === '/agent') fixture.emit('agent-page');
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<input aria-label="Draft">');
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
const clients = [];
let rig, locked, controlLocked;

async function marker(path) {
  const stop = performance.now() + 3500;
  while (performance.now() < stop) {
    try {
      return Number(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await delay(5);
    }
  }
  assert.fail('The runtime fixture did not reach ' + path);
}

async function connect(instrument = false) {
  const client = new Client({ name: 'browser-workspace-release-fixture', version: '1' });
  clients.push(client);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      ...(instrument ? ['--import', router] : []),
      join(source, 'src/runtime-mcp.js'),
      configuration,
    ],
    env: { AGENTLANE_STATE_DIR: rig.bridgeState, AGENTLANE_SESSION_FILE: sessionFile },
  });
  await client.connect(transport);
  return { client, transport };
}

function execute(client, adapter, intent, args = {}) {
  return client.callTool({
    name: 'runtime_execute',
    arguments: { adapter, intent, arguments: args },
  });
}

function ok(reply) {
  assert(!reply.isError, reply.content[0]?.text);
  return reply.structuredContent ?? JSON.parse(reply.content[0].text);
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    skipOpen: true,
    timeout: 12000,
  });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human.locator('input').fill('synthetic human draft');
  const selection = () =>
    rig.worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ active: true, windowId }))[0]?.id,
      rig.metadata.humanWindow,
    );
  const humanTab = await selection();
  assert(Number.isInteger(humanTab));
  await createSessionKey(sessionFile);
  await writeFile(
    configuration,
    JSON.stringify({ browser: true, workspace: directory, ...(registry ? { control } : {}) }),
    {
      mode: 0o600,
    },
  );
  await writeFile(
    router,
    `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
const spawn = child.spawn;
child.spawn = (command, args, options) => spawn(command,
  args?.[0]?.endsWith('/workspace-mcp.js') ? ['--import', ${JSON.stringify(adapter)}, ...args] : args,
  options);
syncBuiltinESMExports();
process.stdin.once('end', () => writeFileSync(${JSON.stringify(eof)}, String(Date.now())));
`,
  );
  await writeFile(
    adapter,
    `
import { Workspace } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace.js')).href)};
import { writeFileSync } from 'node:fs';
const transaction = Workspace.prototype.transaction;
Workspace.prototype.transaction = function (...args) {
  writeFileSync(${JSON.stringify(reached)}, String(Date.now()));
  return transaction.apply(this, args);
};
`,
  );
  const { client, transport } = await connect(true);
  const originalPid = transport.pid;
  assert(Number.isInteger(originalPid));
  const owner = registry?.list()[0].id;
  const navigation = once(fixture, 'agent-page', { signal: AbortSignal.timeout(5000) });
  const opened = ok(await execute(client, 'browser', 'open', { url: origin + '/agent' }));
  assert(opened.id);
  await navigation;
  const page = await rig.ready();
  await page.locator('input').fill('exact agent draft');

  workspace.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const running = execute(client, 'workspace', 'edit', {
    name: 'draft.txt',
    version: 1,
    body: 'second revision',
  }).then(
    (reply) => ({ reply }),
    (error) => ({ error }),
  );
  await marker(reached);
  const editId = registry?.db
    .prepare(
      "SELECT max(id) AS id FROM action WHERE agent=? AND adapter='workspace' AND intent='edit'",
    )
    .get(owner).id;
  const editOutcome = () =>
    registry?.db.prepare('SELECT outcome FROM action WHERE id=?').get(editId)?.outcome;
  if (registry) assert.equal(editOutcome(), 'running');
  assert.equal(workspace.read('draft.txt').version, 1);

  const started = performance.now();
  let closing,
    active = client,
    readUnderWriteLockMs,
    competingEditRefusedWhileWaiting;
  if (teardown) {
    if (controlLock || controlTimeout) {
      registry.db.exec('BEGIN IMMEDIATE');
      controlLocked = true;
    }
    closing = client.close();
    await marker(eof);
    if (controlLocked) {
      await delay(controlTimeout ? 1650 : 100);
      assert.equal(registry.controlState(owner), 'enabled');
      registry.db.exec('ROLLBACK');
      controlLocked = false;
      if (controlLock) {
        const deadline = performance.now() + 800;
        while (registry.controlState(owner) === 'enabled' && performance.now() < deadline)
          await delay(5);
      }
    }
    await delay(30);
  } else {
    assert.equal(
      ok(await execute(client, 'browser', 'open', { action: 'release' })).released,
      true,
    );
    assert.equal(editOutcome(), 'running');
    assert.equal(registry.controlState(owner), 'enabled');
    const readStarted = performance.now();
    const read = await client.callTool(
      {
        name: 'runtime_execute',
        arguments: { adapter: 'workspace', intent: 'observe', arguments: { name: 'draft.txt' } },
      },
      undefined,
      { signal: AbortSignal.timeout(500) },
    );
    assert.equal(ok(read).version, 1);
    assert.equal(editOutcome(), 'running');
    readUnderWriteLockMs = performance.now() - readStarted;
    const competingEdit = await execute(client, 'workspace', 'edit', {
      name: 'draft.txt',
      version: 1,
      body: 'competing revision',
    });
    assert.equal(competingEdit.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(competingEdit.structuredContent?.mayHaveExecuted, false);
    assert.match(competingEdit.content[0].text, /Another staged edit/);
    competingEditRefusedWhileWaiting = true;
  }
  const fixtureGateMs = performance.now() - started;
  const controlBeforeCommit = registry?.controlState(owner) ?? null;
  if (requireShutdownFence) assert.equal(controlBeforeCommit, 'closed');
  assert.equal(workspace.read('draft.txt').version, 1);
  workspace.db.exec('ROLLBACK');
  locked = false;
  const { reply } = await running;
  if (closing) {
    await closing;
    if (registry) assert.equal(registry.controlState(owner), 'closed');
    assert.equal(await page.locator('input').inputValue(), 'exact agent draft');
    active = (await connect()).client;
  } else assert.equal(ok(reply).version, 2);

  const { version, body } = workspace.read('draft.txt');
  const acknowledged = Boolean(reply && !reply.isError);
  if (teardown) {
    assert.equal(acknowledged, false);
    if (requireShutdownFence || requireNoLateEdit)
      assert.deepEqual({ version, body }, { version: 1, body: 'first revision' });
  } else {
    assert.deepEqual({ version, body }, { version: 2, body: 'second revision' });
    assert.equal(editOutcome(), 'acknowledged');
    const release = registry
      .history(owner)
      .find(({ adapter, intent }) => adapter === 'browser' && intent === 'release');
    assert.equal(release?.outcome, 'acknowledged');
  }
  const status = ok(await execute(active, 'browser', 'open', { action: 'status' }));
  assert.equal(status.surface?.id, opened.id);
  assert.equal(status.surface?.control, 'DISCONNECTED');
  assert.equal(ok(await execute(active, 'browser', 'open', { action: 'resume' })).id, opened.id);
  assert.equal(await page.locator('input').inputValue(), 'exact agent draft');
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  assert.equal(await selection(), humanTab);
  console.log(
    JSON.stringify({
      mode: teardown ? 'shutdown' : 'release',
      sameMcpConnection: active === client && transport.pid === originalPid,
      controlLock,
      controlTimeout,
      noControl,
      controlBeforeCommit,
      fixtureGateMs,
      workspaceVersion: version,
      workspaceAcknowledged: acknowledged,
      readUnderWriteLockMs,
      competingEditRefusedWhileWaiting,
      workspaceHistory: editOutcome(),
      releaseRecordedSeparately: !teardown,
      exactBrowserDraftPreserved: true,
      syntheticHumanDraftAndSelectionPreserved: true,
    }),
  );
} finally {
  if (controlLocked) registry.db.exec('ROLLBACK');
  if (locked) workspace.db.exec('ROLLBACK');
  await Promise.allSettled(clients.map((client) => client.close()));
  registry?.close();
  workspace.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
  await rm(root, { recursive: true, force: true });
}
