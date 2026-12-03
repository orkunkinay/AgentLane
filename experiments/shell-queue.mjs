import { workerProgram } from './worker-program.mjs';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ShellQueue } from '../src/shell-queue.js';
import { attentionControl } from '../src/attention-control.js';
const [socket, image] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), 'agentlane-shell-queue-')),
  directory = join(root, 'queue'),
  config = join(root, 'config.json');
const args = (mode) => ['scripts/shell-worker.mjs', mode, directory, socket, image];
let client, child, queue, service, registered;
const launchd = process.env.AGENTLANE_TEST_LAUNCHD === '1' && process.platform === 'darwin';
const domain = 'gui/' + process.getuid();
async function worker() {
  if (launchd) {
    if (!registered) {
      await promisify(execFile)('/bin/launchctl', [
        'bootstrap',
        domain,
        join(root, 'worker.plist'),
      ]);
      registered = domain + '/' + service.Label;
    }
    return;
  }
  const [executable, ...arguments_] = service.ProgramArguments;
  child = spawn(executable, arguments_, {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, ...service.EnvironmentVariables },
  });
}
async function stop(signal) {
  if (registered) {
    if (signal === 'SIGKILL') {
      await promisify(execFile)('/bin/launchctl', ['kill', 'SIGKILL', registered]);
    } else {
      await promisify(execFile)('/bin/launchctl', ['bootout', registered]);
      registered = undefined;
    }
    return;
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'exit');
    child.kill(signal);
    await done;
  }
  child = null;
}
async function connect() {
  client = new Client({ name: 'durable-shell-fixture', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
}
async function call(intent, args) {
  const r = await client.callTool({
    name: 'runtime_execute',
    arguments: { adapter: 'terminal', intent, arguments: args },
  });
  assert.ok(!r.isError, r.content[0].text);
  return JSON.parse(r.content[0].text);
}
async function until(id, state) {
  const end = performance.now() + (launchd ? 45000 : 20000);
  while (performance.now() < end) {
    const record = queue.status(id);
    if (record.state === state) return record;
    await delay(50);
  }
  throw Error('Expected ' + state + ' got ' + queue.status(id).state);
}
try {
  await promisify(execFile)(process.execPath, args('init'));
  service = await workerProgram(
    root,
    directory,
    { ...process.env, AGENTLANE_STATE_DIR: root },
    args('run'),
  );
  await writeFile(config, JSON.stringify({ terminal: { socket, image, queue: directory } }));
  queue = new ShellQueue(directory, socket, image);
  await connect();
  const id = randomUUID(),
    script = "printf 'durable output'";
  await call('submit', { id, script });
  await call('control', { id, op: 'pause' });
  assert.equal((await call('status', { id })).state, 'suspended');
  await worker();
  await call('control', { id, op: 'resume' });
  await client.close();
  const finished = await until(id, 'completed');
  assert.equal(finished.result.stdout, 'durable output');
  await connect();
  assert.deepEqual(await call('submit', { id, script }), finished);
  const uncertain = randomUUID();
  await call('submit', { id: uncertain, script: 'sleep 2' });
  await until(uncertain, 'running');
  await stop('SIGKILL');
  await worker();
  await until(uncertain, 'outcome_unknown');
  assert.equal(
    (await call('submit', { id: uncertain, script: 'sleep 2' })).state,
    'outcome_unknown',
  );
  const cancelled = randomUUID();
  await call('submit', { id: cancelled, script: 'sleep 4' });
  await until(cancelled, 'running');
  attentionControl('pause', root);
  assert.equal((await call('control', { id: cancelled, op: 'cancel' })).state, 'cancelling');
  await until(cancelled, 'cancelled');
  console.log(
    'Verified disconnected execution, exact duplicate, pause, cancellation during emergency suspension and no replay after worker SIGKILL.',
  );
} finally {
  await stop('SIGTERM');
  await client?.close();
  queue?.close();
  await rm(root, { recursive: true, force: true });
}
