import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
test('runtime routes authorized semantic edits and denies unavailable targets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'files'),
    file = join(root, 'config.json');
  new Workspace(dir, [{ name: 'document', body: 'unsaved fixture' }]).close();
  writeFileSync(file, JSON.stringify({ workspace: dir }));
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', file],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const call = (adapter, intent, args) =>
    client.callTool({ name: 'runtime_execute', arguments: { adapter, intent, arguments: args } });
  const observed = await call('workspace', 'observe', { name: 'document' });
  assert.equal(JSON.parse(observed.content[0].text).body, 'unsaved fixture');
  assert.equal(
    (await call('workspace', 'edit', { name: 'document', body: 'new', version: 1 })).isError,
    undefined,
  );
  assert.ok((await call('terminal', 'run', { script: 'true' })).isError);
  writeFileSync(join(root, 'attention-paused'), '');
  assert.ok((await call('workspace', 'edit', { name: 'document', body: 'x', version: 2 })).isError);
  assert.equal(
    JSON.parse((await call('workspace', 'observe', { name: 'document' })).content[0].text).body,
    'new',
  );
});
