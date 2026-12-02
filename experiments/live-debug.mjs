import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Workspace } from '../src/workspace.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [socket, image] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), 'lane-debug-')),
  directory = join(root, 'stage');
const client = new Client({ name: 'debug-fixture', version: '1' }),
  body = 'const first = 41;\nconst second = first + 1;\nconsole.log(second);\n';
const ws = new Workspace(directory, [{ name: 'main.cjs', body }]);
try {
  const cfg = join(root, 'config.json');
  await writeFile(cfg, JSON.stringify({ workspace: directory, terminal: { socket, image } }));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', cfg],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const r = await client.callTool({
    name: 'runtime_debug_start',
    arguments: { entry: 'main.cjs', names: ['main.cjs'] },
  });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(JSON.parse(r.content[0].text).versions['main.cjs'], 1);
  const tool = (intent, args = {}) =>
    client.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'terminal', intent, arguments: args },
    });
  async function readUntil(pattern, offset = 0) {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const obs = await tool('observe');
      assert.ok(!obs.isError, obs.content[0].text);
      const state = JSON.parse(obs.content[0].text);
      if (pattern.test(state.text.slice(offset))) return state;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Expected debugger output did not arrive.');
  }
  const start = await readUntil(/break on start in .*main.cjs:1[\s\S]*debug>/i);
  const input = (state, data) =>
    tool('input', { frame: state.frame, revision: state.revision, data });
  assert.ok(!(await input(start, 'next\n')).isError);
  const step = await readUntil(/main.cjs:2[\s\S]*debug>/i, start.text.length);
  assert.ok((await input(start, 'cont\n')).isError);
  assert.ok(!(await input(step, 'backtrace\n')).isError);
  await readUntil(/main.cjs:2/i, step.text.length);
  assert.ok(!(await tool('close')).isError);
  console.log(
    'Verified a real inspector pause, next-line step, stale command refusal, stack inspection and close.',
  );
} finally {
  await client.close();
  ws.close();
  await rm(root, { recursive: true, force: true });
}
