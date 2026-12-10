import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { ControlRegistry } from '../src/control-registry.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace, sqliteBusy } from '../src/workspace.js';
import { createRig } from './benchmark/rig.mjs';

const source = await realpath(resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.'));
const requireReceipts = process.argv.includes('--require-receipts');
const root = await mkdtemp(join(tmpdir(), 'al-receipts-'));
const socket = join(root, 'engine.sock');
const sourceRouter = join(root, 'router.mjs');
const sourceAdapter = join(root, 'adapter.mjs');
const witness = join(root, 'calls');
const go = join(root, 'release');
const container = 'b'.repeat(64);
const image = 'sha256:' + 'a'.repeat(64);
const control = join(root, 'control');
const documents = join(root, 'workspace');
const jobs = join(root, 'jobs');
const config = join(root, 'runtime.json');
const workspace = new Workspace(documents, [{ name: 'note', body: 'original' }]);
const registry = new ControlRegistry(control, true);
const queue = new ExecutionQueue(jobs, socket, image, true);
const stubSocket = createSocketServer();
let writes = 0;
const fixture = createServer((req, res) => {
  if (req.method === 'POST') writes++;
  res.setHeader('content-type', 'text/html');
  res.end(
    '<button style="width:150px;height:80px" onclick="fetch(location.pathname,{method:\'POST\'})">Save</button>',
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
await new Promise((resolve) => stubSocket.listen(socket, resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
const client = new Client({ name: 'pause-receipt-fixture', version: '1' });
let rig;

async function calls() {
  return (await readFile(witness, 'utf8')).trim().split('\n').filter(Boolean);
}

async function waitFor(check) {
  const deadline = performance.now() + 6500;
  while (performance.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      if (!sqliteBusy(error)) throw error;
    }
    await delay(10);
  }
  assert.fail('Missing pause receipt fixture witness.');
}

const call = (adapter, intent, args = {}) =>
  client.callTool(
    {
      name: 'runtime_execute',
      arguments: { adapter, intent, arguments: args },
    },
    undefined,
    { timeout: 8500 },
  );

function receipt(id, adapter, intent, result) {
  const row = registry
    .history(id)
    .find((event) => event.adapter === adapter && event.intent === intent);
  assert(row, 'Missing history for ' + adapter + '.' + intent);
  assert(result.isError, adapter + '.' + intent);
  return {
    adapter,
    intent,
    code: result.structuredContent?.code,
    pauseReason: result.structuredContent?.pauseReason,
    mayHaveExecuted: result.structuredContent?.mayHaveExecuted,
    history: row.outcome,
  };
}

try {
  await writeFile(witness, '', { mode: 0o600 });
  await writeFile(
    sourceRouter,
    `
    import child from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    const spawn = child.spawn;
    const adapters = ['/native-mcp.js', '/display-mcp.js', '/shell-mcp.js'];
    child.spawn = (command, args, options) => spawn(command,
      adapters.some((suffix) => args?.[0]?.endsWith(suffix))
        ? ['--import', ${JSON.stringify(sourceAdapter)}, ...args] : args,
      options);
    syncBuiltinESMExports();
  `,
  );
  await writeFile(
    sourceAdapter,
    `
    import child from 'node:child_process';
    import {appendFileSync, existsSync} from 'node:fs';
    import {promisify} from 'node:util';
    import {setTimeout as delay} from 'node:timers/promises';
    import {syncBuiltinESMExports} from 'node:module';
    const record = (call) => appendFileSync(${JSON.stringify(witness)}, call + '\\n');
    const original = child.execFileSync;
    child.execFileSync = (file, args, options) => {
      if (file === '/usr/bin/pmset') return "Now drawing from 'AC Power'";
      if (file.endsWith('/window-observer') &&
          file !== ${JSON.stringify(join(source, 'artifacts/native/window-observer'))})
        throw Error('Unexpected native observer path in the fixture.');
      if (file !== ${JSON.stringify(join(source, 'artifacts/native/window-observer'))})
        return original(file, args, options);
      record('native-' + args[0]);
      return JSON.stringify({pid: 1234, window: 9});
    };
    function disabled(file, args, options, callback) {
      if (file.endsWith('/artifacts/native/resource-sample') && typeof callback === 'function') {
        queueMicrotask(() => callback(null, '{"networkBytes":0,"thermal":0,"lowPower":false}'));
        return;
      }
      throw Error('Use the fixture engine wrapper.');
    }
    Object.defineProperty(disabled, promisify.custom, {value: async (file, args) => {
      if (file !== '/usr/local/bin/docker' || args[1] !== ${JSON.stringify('unix://' + socket)})
        throw Error('Unexpected engine in the fixture.');
      record('engine-' + args[2]);
      if (args[2] === 'image') return {stdout: 'null', stderr: ''};
      if (args[2] === 'run') {
        const deadline = performance.now() + 4000;
        while (!existsSync(${JSON.stringify(go)}) && performance.now() < deadline) await delay(5);
        if (!existsSync(${JSON.stringify(go)})) throw Error('Fixture did not release the display receipt.');
        return {stdout: ${JSON.stringify(container)}, stderr: ''};
      }
      if (args[2] === 'rm' && args.at(-1) === ${JSON.stringify(container)}) return {stdout: '', stderr: ''};
      throw Error('Unplanned fixture engine command.');
    }});
    child.execFile = disabled;
    syncBuiltinESMExports();
  `,
  );
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    skipOpen: true,
    timeout: 9000,
  });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human2.goto(origin + '/human-two');
  await writeFile(
    config,
    JSON.stringify({
      browser: true,
      workspace: documents,
      control,
      terminal: { socket, image, queue: jobs },
      display: { socket, image },
      native: { pid: 1234, launch: '5-6', id: 9 },
    }),
    { mode: 0o600 },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', sourceRouter, join(source, 'src/runtime-mcp.js'), config],
      env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
      stderr: 'pipe',
    }),
  );
  await waitFor(() => registry.list().length === 1);
  const [{ id, adapters }] = registry.list();
  assert.equal(adapters.split(', ').length, 5, adapters);
  assert(!(await call('browser', 'open', { url: origin + '/agent' })).isError);
  await rig.ready();
  const imageResult = await call('browser', 'observe');
  assert(!imageResult.isError, imageResult.content[0].text);
  const frame = JSON.parse(imageResult.content[1].text).frame;
  assert.equal(attentionControl('pause', rig.bridgeState), true);
  const before = await calls();
  const job = randomUUID();
  const refused = [];
  for (const [adapter, intent, args] of [
    ['browser', 'point', { frame, x: 50, y: 40 }],
    ['workspace', 'edit', { name: 'note', version: 1, body: 'must not write' }],
    ['terminal', 'run', { script: 'printf fixture' }],
    ['terminal', 'start', { script: 'printf fixture' }],
    ['terminal', 'submit', { id: job, script: 'printf fixture' }],
    ['terminal', 'open', {}],
    ['display', 'open', {}],
    ['native', 'observe', {}],
  ]) {
    const reply = await call(adapter, intent, args);
    assert.match(reply.content[0].text, /attention firewall.*suspended/i);
    const found = receipt(id, adapter, intent, reply);
    if (requireReceipts) {
      assert.equal(found.code, 'OPERATION_CANCELLED');
      assert.equal(found.pauseReason, 'active');
      assert.equal(found.mayHaveExecuted, false);
      assert.equal(found.history, 'global pause');
    } else assert.equal(found.history, 'failed');
    refused.push(found);
  }
  assert.equal(writes, 0);
  assert.equal(workspace.read('note').version, 1);
  assert.equal(queue.list().length, 0);
  assert.deepEqual(await calls(), before);

  assert.equal(attentionControl('resume', rig.bridgeState), false);
  const pending = call('display', 'open', {});
  pending.catch(() => {});
  await Promise.race([
    waitFor(async () => (await calls()).includes('engine-run')),
    pending.then((early) =>
      assert.fail('Display ended before its witness: ' + early.content[0].text),
    ),
  ]);
  assert.equal(attentionControl('pause', rig.bridgeState), true);
  await writeFile(go, '');
  const ambiguous = receipt(id, 'display', 'open', await pending);
  assert.equal(ambiguous.code, 'OPERATION_CANCELLED');
  assert.equal(ambiguous.mayHaveExecuted, true);
  assert.equal(ambiguous.history, 'unknown');
  if (requireReceipts) assert.equal(ambiguous.pauseReason, 'active');
  assert((await calls()).includes('engine-rm'));

  assert.equal(attentionControl('resume', rig.bridgeState), false);
  await writeFile(join(rig.bridgeState, 'attention-last-pause'), 'invalid fixture generation');
  const unavailableResult = await call('workspace', 'edit', {
    name: 'note',
    version: 1,
    body: 'must not write',
  });
  const unavailable = receipt(id, 'workspace', 'edit', unavailableResult);
  assert.match(unavailableResult.content[0].text, /attention firewall.*unavailable/i);
  assert.equal(unavailable.code, 'OPERATION_CANCELLED');
  assert.equal(unavailable.pauseReason, undefined);
  assert.equal(unavailable.history, 'failed');
  assert.equal(workspace.read('note').version, 1);
  console.log(JSON.stringify({ refused, ambiguous, unavailable, noRefusedEffects: true }));
} finally {
  await writeFile(go, '');
  await client.close();
  await rig?.close();
  registry.close();
  workspace.close();
  queue.close();
  await new Promise((resolve) => fixture.close(resolve));
  await new Promise((resolve) => stubSocket.close(resolve));
  await rm(root, { recursive: true, force: true });
}
