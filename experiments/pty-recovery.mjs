import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ContainerPty } from '../src/container-pty.js';
import { createPtyLease } from '../src/pty-lease.js';
import { openEngine } from '../src/isolated-shell.js';
import { attentionControl } from '../src/attention-control.js';
const [socket, image] = process.argv.slice(2);
const engine = await openEngine(socket, image);
const root = mkdtempSync(join(tmpdir(), 'lane-pty-recovery-'));
const lease = join(root, 'grant'),
  config = join(root, 'config.json'),
  clients = [];
let id;
async function connect() {
  const c = new Client({ name: 'pty-recovery', version: '1' });
  clients.push(c);
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/runtime-mcp.js'), config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  return (intent, args = {}) =>
    c.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'terminal', intent, arguments: args },
    });
}
function good(r) {
  assert.ok(!r.isError, r.content[0].text);
  return JSON.parse(r.content[0].text);
}
try {
  await createPtyLease(lease, new ContainerPty(engine, socket, image));
  const db = new DatabaseSync(lease);
  id = db.prepare('SELECT id FROM pty_grant').get().id;
  db.close();
  writeFileSync(config, JSON.stringify({ terminal: { socket, image, ptyLease: lease } }));
  const first = await connect(),
    next = await connect();
  good(await first('open'));
  assert.ok((await next('open')).isError);
  async function send(call, command) {
    const { frame, revision } = good(await call('observe'));
    good(await call('input', { frame, revision, data: command + '\n' }));
  }
  await send(first, 'export RETAINED=runtime; printf "saved\\n"');
  await delay(120);
  const stale = good(await first('observe'));
  if (process.env.AGENTLANE_PTY_CRASH === '1') {
    const pid = clients[0].transport.pid;
    assert.ok(Number.isInteger(pid) && pid > 0);
    process.kill(pid, 'SIGKILL');
  } else await clients[0].close();
  const end = performance.now() + 3000;
  let result;
  do {
    result = await next('open');
    if (!result.isError) break;
    await delay(80);
  } while (performance.now() < end);
  assert.ok(good(result).priorOutputUnavailable);
  assert.ok(
    (await next('input', { frame: stale.frame, revision: stale.revision, data: 'false\n' }))
      .isError,
  );
  const beforePause = good(await next('observe'));
  attentionControl('pause', root);
  attentionControl('resume', root);
  const refused = await next('input', {
    frame: beforePause.frame,
    revision: beforePause.revision,
    data: "printf 'OLD%s\\n' 'FRAME'\n",
  });
  assert.equal(refused.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  await send(next, 'printf "value=%s\\n" "$RETAINED"');
  let observed;
  for (let i = 0; i < 60; i++) {
    observed = good(await next('observe'));
    if (observed.text.includes('value=runtime')) break;
    await delay(40);
  }
  assert.ok(observed.text.includes('value=runtime'));
  assert.ok(!observed.text.includes('OLDFRAME'));
  good(await next('close'));
  assert.ok((await next('open')).isError);
  console.log(
    'Verified exclusive PTY ownership, survival after MCP disconnect, preserved shell variable, stale input refusal and removal.',
  );
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  if (id)
    await engine.control(['rm', '--force', id]).catch((e) => {
      if (!e.stderr?.includes('No such container')) throw e;
    });
  rmSync(root, { recursive: true, force: true });
}
