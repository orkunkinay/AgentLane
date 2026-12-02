import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { observe } from './acceptance-observer.mjs';
const root = await mkdtemp(join(tmpdir(), 'appkit-editor-'));
const dir = join(root, 'work'),
  config = join(root, 'config.json');
const workspace = new Workspace(dir, [
  { name: 'note', body: 'first\nsecond\n' + 'more text\n'.repeat(90) },
]);
const clients = [];
async function connect() {
  const c = new Client({ name: 'native-editor-trial', version: '1' });
  clients.push(c);
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  return async (intent, args) => {
    const r = await c.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'workspace', intent, arguments: args },
    });
    if (r.isError) throw Error(r.content[0].text);
    return JSON.parse(r.content.find((item) => item.type === 'text').text);
  };
}
try {
  await writeFile(config, JSON.stringify({ workspace: dir }));
  const first = await connect(),
    second = await connect();
  const stop = await observe();
  let observation;
  try {
    const view = (call, top = 0) => call('editorView', { name: 'note', top });
    const input = (call, frame, action, args) => call('editorInput', { frame, action, ...args });
    const a = await view(first),
      b = await view(second);
    assert.equal(a.width, 1000);
    assert.equal(a.height, 760);
    await assert.rejects(input(second, a.frame, 'insert', { text: 'wrong owner' }), /fresh/);
    const pos = await input(first, a.frame, 'click', { x: 17, y: 40 });
    assert.equal(pos.selection.offset, 6);
    const extended = await input(first, (await view(first)).frame, 'extend', { x: 78, y: 40 });
    assert.deepEqual(extended.selection, { offset: 6, length: 6 });
    await input(first, (await view(first)).frame, 'insert', { text: 'agent' });
    assert.ok(workspace.read('note').body.startsWith('first\nagent\n'));
    await assert.rejects(input(second, b.frame, 'insert', { text: 'stale' }), /expired/);
    const fresh = await view(first);
    workspace.hold(true);
    workspace.hold(false);
    await assert.rejects(
      input(first, fresh.frame, 'insert', { text: 'after handback' }),
      /expired/,
    );
    assert.ok((await view(second, 480)).top > 0);
  } finally {
    observation = await stop();
  }
  console.log(
    JSON.stringify({
      selectedAndReplaced: true,
      scrolled: true,
      ownershipAndVersionFenced: true,
      observation,
    }),
  );
  if (observation)
    for (const k of [
      'pointerChanges',
      'clipboardRevisionChanges',
      'spaceNotifications',
      'foregroundAppChanges',
      'foregroundWindowChanges',
    ])
      assert.equal(observation[k], 0, k);
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
