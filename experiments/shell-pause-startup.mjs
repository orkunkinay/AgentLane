import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { ShellQueue } from '../src/shell-queue.js';

const [socket, image, mode] = process.argv.slice(2);
assert([undefined, '--direct', '--uncertain-cleanup'].includes(mode));
const direct = mode === '--direct';
const uncertainCleanup = mode === '--uncertain-cleanup';
const root = await mkdtemp(join(tmpdir(), 'al-shell-pause-'));
const directory = join(root, 'queue');
const gate = join(root, 'gate.mjs');
const trace = join(root, 'trace.jsonl');
const go = join(root, 'release');
let queue, child, exited, client;
const args = (mode) => ['scripts/shell-worker.mjs', mode, directory, socket, image];

async function until(read) {
  const end = performance.now() + 12000;
  do {
    const result = await read();
    if (result) return result;
    await delay(15);
  } while (performance.now() < end);
  throw Error('Timed out waiting for the disposable command.');
}
async function events() {
  return (await readFile(trace, 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

try {
  if (!direct) await promisify(execFile)(process.execPath, args('init'));
  // Hold the first real Docker create receipt. The worker owns the exact container,
  // and its ordinary cleanup path remains responsible for removing it.
  await writeFile(
    gate,
    `
import child from 'node:child_process';
import { existsSync, appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
const run = promisify(child.execFile);
const start = child.spawn;
const trace = (event, id) =>
  appendFileSync(${JSON.stringify(trace)}, JSON.stringify({event, id}) + '\\n');
let held = false;
let firstId;
function execFile(...args) { return original(...args); }
const original = child.execFile;
Object.defineProperty(execFile, promisify.custom, { value(file, args, opts) {
  const result = run(file, args, opts);
  if (file !== '/usr/local/bin/docker') return result;
  if (args[2] === 'rm' && args.at(-1) === firstId) return result.then((value) => {
    trace('removed', firstId);
    if (${uncertainCleanup}) throw Error('Injected loss of cleanup acknowledgement.');
    return value;
  });
  if (args[2] !== 'create') return result;
  const first = !held;
  held = true;
  const gated = result.then(async (value) => {
    trace('created', value.stdout.trim());
    if (first) {
      firstId = value.stdout.trim();
      const deadline = performance.now() + 10000;
      while (!existsSync(${JSON.stringify(go)}) && performance.now() < deadline)
        await delay(10);
    }
    return value;
  });
  gated.child = result.child;
  return gated;
} });
child.execFile = execFile;
child.spawn = (...args) => {
  if (args[0] === '/usr/local/bin/docker' && args[1][2] === 'start')
    trace('started', args[1][4]);
  return start(...args);
};
syncBuiltinESMExports();
`,
  );
  const id = randomUUID();
  const script = "printf 'fresh command'";
  const call = () => client.callTool({ name: 'shell_run', arguments: { script } });
  let command;
  if (direct) {
    client = new Client({ name: 'shell-pause-fixture', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', gate, 'src/shell-mcp.js', socket, image],
        env: { AGENTLANE_STATE_DIR: root },
      }),
    );
    command = call();
  } else {
    queue = new ShellQueue(directory, socket, image);
    queue.submit(id, script);
    child = spawn(process.execPath, ['--import', gate, ...args('run')], {
      env: { ...process.env, AGENTLANE_STATE_DIR: root },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    exited = once(child, 'exit');
  }
  const [created] = await until(async () => {
    const observed = await events();
    return observed.length ? observed : undefined;
  });
  assert.equal(created.event, 'created');
  assert.match(created.id, /^[a-f0-9]{64}$/);
  if (queue) assert.equal(queue.status(id).state, 'running');
  attentionControl('pause', root);
  attentionControl('resume', root);
  const resumedAt = performance.now();
  await writeFile(go, '');
  if (direct) {
    const refusal = await command;
    assert.equal(refusal.structuredContent?.code, 'OPERATION_CANCELLED');
    assert.equal(refusal.structuredContent?.mayHaveExecuted, false);
    assert.equal(JSON.parse((await call()).content[0].text).stdout, 'fresh command');
  } else {
    const expected = uncertainCleanup ? 'outcome_unknown' : 'completed';
    const result = await until(() => {
      const record = queue.status(id);
      return record.state === expected ? record : undefined;
    });
    if (uncertainCleanup) {
      assert.equal(result.result, null);
      assert.equal(queue.submit(id, script).state, 'outcome_unknown');
    } else assert.equal(result.result.stdout, 'fresh command');
  }
  const completionMs = performance.now() - resumedAt;
  if (uncertainCleanup) {
    // Observe another scheduler cycle after the duplicate submission.
    await delay(600);
    assert.equal(queue.status(id).state, 'outcome_unknown');
  }
  const observed = await events();
  const staleStarted = observed.some((e) => e.event === 'started' && e.id === created.id);
  const eventNames = observed.map((e) => e.event);
  console.log(
    JSON.stringify({ mode: mode ?? 'queued', staleStarted, completionMs, events: eventNames }),
  );
  assert.equal(staleStarted, false, 'The pre-pause container started after resume.');
  assert.deepEqual(
    eventNames,
    uncertainCleanup ? ['created', 'removed'] : ['created', 'removed', 'created', 'started'],
  );
} finally {
  await writeFile(go, '');
  child?.kill('SIGTERM');
  await exited;
  await client?.close();
  queue?.close();
  await rm(root, { recursive: true, force: true });
}
