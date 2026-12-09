import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Workspace } from '../src/workspace.js';
import { attentionControl } from '../src/attention-control.js';
import { editorBinary } from '../src/appkit-editor.js';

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

async function assertEditPause(t, editor) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'workspace-mcp-pause-'));
  const directory = join(root, 'workspace');
  const admitted = join(root, 'admitted');
  const gate = join(root, 'writer-held');
  const preload = join(root, 'preload.mjs');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const client = new Client({ name: 'fixture', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    preload,
    `
      import { existsSync, writeFileSync } from 'node:fs';
      import { Workspace } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/workspace.js')).href)};
      const prototype = Workspace.prototype;
      // Pause before the write begins in either implementation.
      const entry = typeof prototype.transaction === 'function' ? 'transaction' : 'edit';
      const write = prototype[entry];
      prototype[entry] = function (...args) {
        prototype[entry] = write;
        writeFileSync(${JSON.stringify(admitted)}, '');
        const sleep = new Int32Array(new SharedArrayBuffer(4));
        const deadline = performance.now() + 4000;
        while (!existsSync(${JSON.stringify(gate)})) {
          if (performance.now() >= deadline) throw Error('Writer did not acquire the lock');
          Atomics.wait(sleep, 0, 0, 5);
        }
        return write.apply(this, args);
      };
    `,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, 'src/workspace-mcp.js', directory],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  async function edit() {
    if (!editor)
      return client.callTool({
        name: 'workspace_edit',
        arguments: { name: 'note', version: 1, body: 'after' },
      });
    const observed = await client.callTool({
      name: 'workspace_editor_observe',
      arguments: { name: 'note' },
    });
    assert.ok(!observed.isError, observed.content[0].text);
    const { frame } = JSON.parse(observed.content[1].text);
    return client.callTool({
      name: 'workspace_editor_input',
      arguments: { frame, action: 'insert', text: 'after' },
    });
  }
  const pending = edit();
  const deadline = performance.now() + 5000;
  while (!existsSync(admitted) && performance.now() < deadline) await delay(10);
  assert.ok(existsSync(admitted));
  workspace.db.exec('BEGIN IMMEDIATE');
  try {
    writeFileSync(gate, '');
    attentionControl('pause', root);
  } finally {
    workspace.db.exec('COMMIT');
  }
  const paused = await pending;
  assert.ok(paused.isError);
  assert.match(paused.content[0].text, /Attention Firewall: suspended/);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'before', version: 1 });
  attentionControl('resume', root);
  assert.ok(!(await edit()).isError);
  assert.deepEqual(
    { ...workspace.read('note') },
    { body: editor ? 'afterbefore' : 'after', version: 2 },
  );
}

test('direct MCP edits recheck emergency pause after acquiring the workspace writer lock', (t) =>
  assertEditPause(t, false));

test(
  'AppKit MCP inserts recheck emergency pause after rendering and acquiring the writer lock',
  {
    skip: process.platform !== 'darwin' || !existsSync(editorBinary),
  },
  (t) => assertEditPause(t, true),
);
