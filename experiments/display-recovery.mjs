import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [socket, image] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'display-recovery-'));
process.env.AGENTLANE_STATE_DIR = dir;
const { issueDisplay } = await import('../src/display-lease.js');
const { openEngine } = await import('../src/isolated-shell.js');
const { attentionControl } = await import('../src/attention-control.js');
const engine = await openEngine(socket, image);
const path = join(dir, 'grant');
let id;
const clients = [];
async function connect() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/display-mcp.js', socket, image, path],
    env: { AGENTLANE_STATE_DIR: dir },
  });
  const client = new Client({ name: 'display-test', version: '1' });
  clients.push(client);
  await client.connect(transport);
  return (name, args = {}) => client.callTool({ name: 'display_' + name, arguments: args });
}
try {
  await issueDisplay(path, engine, image, socket);
  const db = new DatabaseSync(path);
  id = db.prepare('SELECT id FROM grant_record').get().id;
  db.close();
  const first = await connect(),
    second = await connect();
  assert.ok(!(await first('open')).isError);
  assert.ok((await second('open')).isError);
  const frame = async (call) =>
    JSON.parse((await call('observe')).content.find((item) => item.type === 'text').text).frame;
  assert.ok(
    !(
      await first('input', {
        action: 'type',
        text: 'echo retained > /tmp/work',
        frame: await frame(first),
      })
    ).isError,
  );
  assert.ok(
    !(await first('input', { action: 'key', key: 'Return', frame: await frame(first) })).isError,
  );
  const interrupted = await frame(first);
  attentionControl('pause');
  attentionControl('resume');
  const refused = await first('input', {
    action: 'type',
    frame: interrupted,
    text: 'echo stale',
  });
  assert.equal(refused.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  const stale = await frame(first);
  attentionControl('pause');
  try {
    assert.ok(!(await first('pause')).isError);
  } finally {
    attentionControl('resume');
  }
  await clients[0].close();
  const resumed = await second('open');
  assert.equal(JSON.parse(resumed.content[0].text).paused, true);
  assert.ok(!(await second('resume')).isError);
  assert.ok((await second('input', { action: 'key', key: 'Return', frame: stale })).isError);
  await frame(second);
  assert.equal((await engine.control(['exec', id, 'cat', '/tmp/work'])).stdout.trim(), 'retained');
  assert.ok(!(await second('close')).isError);
  assert.ok((await second('open')).isError);
  console.log(
    'Verified exclusive reconnect, paused state, retained file, stale frame refusal and final deletion.',
  );
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  if (id)
    await engine.control(['rm', '--force', id]).catch((e) => {
      if (!e.stderr?.includes('No such container')) throw e;
    });
  rmSync(dir, { recursive: true });
}
