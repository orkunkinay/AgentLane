import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [socket, image] = process.argv.slice(2);
const dir = await mkdtemp(join(tmpdir(), 'shell-stream-'));
const cfg = join(dir, 'config.json'),
  client = new Client({ name: 'shell-stream-fixture', version: '1' });
try {
  await writeFile(cfg, JSON.stringify({ terminal: { socket, image } }));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', cfg],
      env: { AGENTLANE_STATE_DIR: dir },
    }),
  );
  async function call(intent, args = {}) {
    const r = await client.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'terminal', intent, arguments: args },
    });
    if (r.isError) throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  const { id } = await call('start', {
    script: 'printf "%s %s" "$PWD" "$FIXTURE"; sleep 1; printf "second" >&2; exit 3',
    directory: 'test',
    environment: { FIXTURE: 'literal $HOME' },
  });
  let state = 'running',
    stdout = 0,
    stderr = 0,
    early = false,
    exit;
  const out = [],
    err = [],
    deadline = performance.now() + 15000;
  while (state === 'running' && performance.now() < deadline) {
    const row = await call('output', { id, stdout, stderr });
    out.push(Buffer.from(row.stdout.base64, 'base64'));
    err.push(Buffer.from(row.stderr.base64, 'base64'));
    stdout = row.stdout.next;
    stderr = row.stderr.next;
    state = row.state;
    exit = row.exit;
    if (stdout > 0 && !stderr && state === 'running') early = true;
    if (state === 'running') await delay(100);
  }
  assert.ok(early);
  assert.equal(state, 'failed');
  assert.equal(exit, 3);
  assert.equal(Buffer.concat(out).toString(), '/tmp/test literal $HOME');
  assert.equal(Buffer.concat(err).toString(), 'second');
  await assert.rejects(call('output', { id, stdout: 10000 }), /offset/);
  const active = await call('start', { script: "printf 'started'; sleep 8; printf 'finished'" });
  const startDeadline = performance.now() + 5000;
  let activeState;
  do {
    activeState = await call('output', { id: active.id });
    if (activeState.stdout.available || activeState.state !== 'running') break;
    await delay(25);
  } while (performance.now() < startDeadline);
  assert.equal(activeState.state, 'running');
  assert.equal(Buffer.from(activeState.stdout.base64, 'base64').toString(), 'started');
  const stopStart = performance.now();
  assert.equal((await call('cancelProcess', { id: active.id })).state, 'cancelled');
  const stopReceiptMs = Math.round(performance.now() - stopStart);
  const stopped = await call('output', { id: active.id });
  assert.equal(Buffer.from(stopped.stdout.base64, 'base64').toString(), 'started');
  console.log(JSON.stringify({ guestOutputObserved: true, stopReceiptMs, state: stopped.state }));
  console.log(
    'Verified early independent stdout, stderr, byte offsets, literal environment, scratch directory, nonzero exit and cancellation.',
  );
} finally {
  await client.close();
  await rm(dir, { recursive: true, force: true });
}
