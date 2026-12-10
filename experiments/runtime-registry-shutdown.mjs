import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireShutdown = process.argv.includes('--require-shutdown');
const exclusive = process.argv.includes('--exclusive');
const long = process.argv.includes('--long');
const releaseOnEof = process.argv.includes('--release-on-eof');
assert(!releaseOnEof || (requireShutdown && !long));
const root = await mkdtemp(join(tmpdir(), 'al-registry-shutdown-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const router = join(root, 'router-probe.mjs');
const adapter = join(root, 'adapter-probe.mjs');
const writer = join(root, 'writer-wait');
const controlProbe = join(root, 'control-read');
const routerEof = join(root, 'router-eof');
const adapterEof = join(root, 'adapter-eof');
const adapterExit = join(root, 'adapter-exit');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const client = new Client({ name: 'registry-shutdown-fixture', version: '1' });
let controlLocked, workspaceLocked;

async function time(path) {
  return Number(
    await readFile(path, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '0';
    }),
  );
}

async function until(predicate, message) {
  const deadline = Date.now() + 4500;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await delay(5);
  }
  assert.fail(message);
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    router,
    `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
import { ControlRegistry } from ${JSON.stringify(pathToFileURL(join(source, 'src/control-registry.js')).href)};
const spawn = child.spawn;
child.spawn = (command, args, options) => {
  const workspace = args?.[0]?.endsWith('/workspace-mcp.js');
  const process = spawn(command, workspace ? ['--import', ${JSON.stringify(adapter)}, ...args] : args, options);
  if (workspace) process.once('exit', () => writeFileSync(${JSON.stringify(adapterExit)}, String(Date.now())));
  return process;
};
syncBuiltinESMExports();
const read = ControlRegistry.prototype.controlState;
ControlRegistry.prototype.controlState = function (...args) {
  writeFileSync(${JSON.stringify(controlProbe)}, String(Date.now()));
  return read.apply(this, args);
};
process.stdin.once('end', () => writeFileSync(${JSON.stringify(routerEof)}, String(Date.now())));
`,
  );
  await writeFile(
    adapter,
    `
import { writeFileSync } from 'node:fs';
import { Workspace } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace.js')).href)};
const transaction = Workspace.prototype.transactionWhenAvailable;
Workspace.prototype.transactionWhenAvailable = function (...args) {
  writeFileSync(${JSON.stringify(writer)}, String(Date.now()));
  return transaction.apply(this, args);
};
process.stdin.once('end', () => writeFileSync(${JSON.stringify(adapterEof)}, String(Date.now())));
`,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', router, join(source, 'src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const [{ id }] = registry.list();
  workspace.db.exec('BEGIN IMMEDIATE');
  workspaceLocked = true;
  const pending = client
    .callTool({
      name: 'runtime_execute',
      arguments: {
        adapter: 'workspace',
        intent: 'edit',
        arguments: { name: 'note', version: 1, body: 'must not commit' },
      },
    })
    .then(
      (reply) => !reply.isError,
      () => false,
    );
  await until(() => time(writer), 'The staged writer did not reach admission.');
  registry.db.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE');
  controlLocked = true;
  const previousRead = await time(controlProbe);
  await until(
    async () => (await time(controlProbe)) > previousRead,
    'No control poll overlapped the lock.',
  );

  const started = Date.now();
  const closing = client.close();
  if (releaseOnEof)
    await until(() => time(routerEof), 'The runtime did not observe EOF while locked.');
  else await delay(long ? 1650 : 550);
  const eofBeforeUnlock = Boolean(await time(adapterEof));
  const exitBeforeUnlock = Boolean(await time(adapterExit));
  assert.equal(registry.controlState(id), 'enabled');
  if (requireShutdown && !releaseOnEof) {
    assert(eofBeforeUnlock, 'The adapter did not receive EOF while the registry was locked.');
    assert(exitBeforeUnlock, 'The adapter did not exit while the registry was locked.');
  } else if (!requireShutdown) assert.equal(eofBeforeUnlock, false);

  const unlocked = Date.now();
  registry.db.exec('ROLLBACK');
  controlLocked = false;
  workspace.db.exec('ROLLBACK');
  workspaceLocked = false;
  const fenced = await until(
    () => registry.controlState(id) === 'closed' && Date.now(),
    'A durable close fence was never recorded.',
  );
  await closing;
  const routerEnded = await time(routerEof);
  const adapterEnded = await time(adapterEof);
  const adapterExited = await time(adapterExit);
  assert(routerEnded && adapterEnded && adapterExited);
  assert.equal(await pending, false);
  const revision = { ...workspace.read('note') };
  if (requireShutdown || !exclusive) assert.deepEqual(revision, { body: 'original', version: 1 });
  else assert([1, 2].includes(revision.version));
  assert.equal(registry.history(id)[0]?.outcome, 'unknown');
  console.log(
    JSON.stringify({
      lock: exclusive ? 'exclusive' : 'reserved',
      long,
      releaseOnEof,
      routerEofMs: routerEnded - started,
      adapterEofMs: adapterEnded - started,
      adapterExitMs: adapterExited - started,
      fenceAfterUnlockMs: fenced - unlocked,
      eofBeforeUnlock,
      exitBeforeUnlock,
      finalVersion: revision.version,
    }),
  );
} finally {
  if (controlLocked) registry.db.exec('ROLLBACK');
  if (workspaceLocked) workspace.db.exec('ROLLBACK');
  await client.close();
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
