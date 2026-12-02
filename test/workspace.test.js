import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace.js';

test('concurrent workspace connections fence stale edits and recover committed versions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'example.txt'),
    dir = join(root, 'state');
  writeFileSync(source, 'initial');
  const a = new Workspace(dir, [source]),
    b = new Workspace(dir);
  assert.equal(b.read('example.txt').version, 1);
  assert.equal(a.edit('example.txt', 1, 'changed').version, 2);
  assert.throws(() => b.edit('example.txt', 1, 'stale'), /version/);
  assert.throws(() => b.edit('example.txt', 2, 'x'.repeat(65537)), /bytes/);
  a.close();
  b.close();
  const resumed = new Workspace(dir);
  assert.equal(resumed.changes('example.txt').original, 'initial');
  assert.equal(resumed.read('example.txt').body, 'changed');
  assert.equal(readFileSync(source, 'utf8'), 'initial');
  assert.throws(() => resumed.read(source), /Unknown/);
  resumed.close();
  symlinkSync(source, join(root, 'link'));
  assert.throws(() => new Workspace(join(root, 'second'), [join(root, 'link')]));
});

test('stdio MCP edits are durable across a server restart', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'lane-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'state'),
    source = join(root, 'note');
  writeFileSync(source, 'one');
  new Workspace(dir, [source]).close();
  async function connect() {
    const client = new Client({ name: 'fixture', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/workspace-mcp.js', dir],
        env: { AGENTLANE_STATE_DIR: root },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  const first = await connect();
  const edit = { name: 'workspace_edit', arguments: { name: 'note', version: 1, body: 'two' } };
  assert.ok(!(await first.callTool(edit)).isError);
  await first.close();
  const second = await connect();
  assert.ok((await second.callTool(edit)).isError);
  const comparison = await second.callTool({ name: 'workspace_diff', arguments: { name: 'note' } });
  assert.ok(!comparison.isError, comparison.content[0].text);
  const diff = JSON.parse(comparison.content[0].text);
  assert.equal(diff.version, 2);
  assert.match(diff.diff, /^-one$/m);
  assert.match(diff.diff, /^\+two$/m);
  const read = await second.callTool({ name: 'workspace_read', arguments: { name: 'note' } });
  assert.deepEqual(JSON.parse(read.content[0].text), { body: 'two', version: 2 });
});
