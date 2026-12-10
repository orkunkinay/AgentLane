import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const delayEof = process.argv.includes('--delay-eof');
const requireCrashFence = process.argv.includes('--require-crash-fence');
const root = await mkdtemp(join(tmpdir(), 'al-workspace-crash-'));
const control = join(root, 'control');
const directory = join(root, 'workspace');
const config = join(root, 'runtime.json');
const routerProbe = join(root, 'router-probe.mjs');
const adapterProbe = join(root, 'adapter-probe.mjs');
const leaseWitness = join(root, 'lease-path');
const admission = join(root, 'waiting-for-writer');
const receivedEof = join(root, 'kernel-eof');
const deliveredEof = join(root, 'delivered-eof');
const allowEof = join(root, 'allow-eof');
const outcomePath = join(root, 'writer-outcome');
const adapterExit = join(root, 'adapter-exit');
const registry = new ControlRegistry(control, true);
const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
const client = new Client({ name: 'workspace-crash-fixture', version: '1' });
let locked;

async function read(path) {
  return readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function until(predicate, message) {
  const deadline = performance.now() + 4500;
  while (performance.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(5);
  }
  assert.fail(message);
}

async function exists(path) {
  return access(path).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
}

try {
  await writeFile(config, JSON.stringify({ workspace: directory, control }), { mode: 0o600 });
  await writeFile(
    routerProbe,
    `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
const spawn = child.spawn;
child.spawn = (command, args, options) => {
  if (args?.[0]?.endsWith('/workspace-mcp.js')) {
    writeFileSync(${JSON.stringify(leaseWitness)}, options.env.AGENTLANE_WORKSPACE_LEASE);
    return spawn(command, ['--import', ${JSON.stringify(adapterProbe)}, ...args], options);
  }
  return spawn(command, args, options);
};
syncBuiltinESMExports();
`,
  );
  await writeFile(
    adapterProbe,
    `
import { existsSync, writeFileSync } from 'node:fs';
import { Workspace } from ${JSON.stringify(pathToFileURL(join(source, 'src/workspace.js')).href)};
const run = Workspace.prototype.transactionWhenAvailable;
Workspace.prototype.transactionWhenAvailable = async function (...args) {
  writeFileSync(${JSON.stringify(admission)}, 'waiting');
  let outcome;
  try {
    const result = await run.apply(this, args);
    outcome = 'committed';
    return result;
  } catch (error) {
    outcome = error.details?.code ?? 'error';
    throw error;
  } finally {
    writeFileSync(${JSON.stringify(outcomePath)}, JSON.stringify({ outcome, eofDelivered: existsSync(${JSON.stringify(deliveredEof)}) }));
  }
};
const emit = process.stdin.emit;
process.stdin.emit = function (event, ...args) {
  if (event !== 'end') return emit.call(this, event, ...args);
  writeFileSync(${JSON.stringify(receivedEof)}, String(Date.now()));
  const deliver = () => {
    writeFileSync(${JSON.stringify(deliveredEof)}, String(Date.now()));
    return emit.call(this, event, ...args);
  };
  if (!${delayEof}) return deliver();
  const gate = setInterval(() => {
    if (!existsSync(${JSON.stringify(allowEof)})) return;
    clearInterval(gate);
    deliver();
  }, 5);
  return true;
};
process.once('exit', () => writeFileSync(${JSON.stringify(adapterExit)}, 'exited'));
`,
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', routerProbe, join(source, 'src/runtime-mcp.js'), config],
    env: { AGENTLANE_STATE_DIR: root, TMPDIR: root },
    stderr: 'ignore',
  });
  const start = performance.now();
  await client.connect(transport);
  const startupMs = performance.now() - start;
  const pid = transport.pid;
  assert(Number.isInteger(pid));
  const [{ id }] = registry.list();
  const lease = await until(
    () => read(leaseWitness),
    'Workspace launch did not report a fixture lease.',
  );
  assert.equal(dirname(relative(root, lease)), '.');
  const pathBeforeCrash = await exists(lease);
  const crashed = new Promise((resolve) => {
    client.onclose = resolve;
  });
  workspace.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const reply = client
    .callTool({
      name: 'runtime_execute',
      arguments: {
        adapter: 'workspace',
        intent: 'edit',
        arguments: { name: 'note', version: 1, body: 'late edit' },
      },
    })
    .then(
      (result) => !result.isError,
      () => false,
    );
  await until(() => read(admission), 'Workspace edit did not reach writer admission.');
  const killedAt = Date.now();
  process.kill(pid, 'SIGKILL');
  await Promise.race([
    crashed,
    delay(3000, undefined, { ref: false }).then(() => assert.fail('Router did not exit.')),
  ]);
  assert.equal(await reply, false);
  await until(() => read(receivedEof), 'The adapter never observed pipe EOF.');
  if (delayEof) assert.equal(await read(deliveredEof), undefined);
  workspace.db.exec('ROLLBACK');
  locked = false;
  const { outcome, eofDelivered } = JSON.parse(
    await until(() => read(outcomePath), 'The writer outcome did not arrive.'),
  );
  if (delayEof) {
    assert.equal(eofDelivered, false);
    assert.equal(outcome, requireCrashFence ? 'RUNTIME_CONNECTION_ENDED' : 'committed');
  } else assert.equal(outcome, 'OPERATION_CANCELLED');
  const pathAfterCrash = await exists(lease);
  assert.equal(pathBeforeCrash, !requireCrashFence);
  assert.equal(pathAfterCrash, !requireCrashFence);
  const finalVersion = workspace.read('note').version;
  assert.equal(finalVersion, delayEof && !requireCrashFence ? 2 : 1);
  assert.equal(registry.controlState(id), 'enabled');
  await writeFile(allowEof, 'release');
  await until(() => read(adapterExit), 'The adapter did not exit.');
  console.log(
    JSON.stringify({
      delayEof,
      outcome,
      eofDelivered,
      finalVersion,
      pathBeforeCrash,
      pathAfterCrash,
      pipeEofMs: Number(await read(receivedEof)) - killedAt,
      startupMs,
    }),
  );
} finally {
  if (locked) workspace.db.exec('ROLLBACK');
  await writeFile(allowEof, 'cleanup');
  await client.close();
  workspace.close();
  registry.close();
  await rm(root, { recursive: true, force: true });
}
