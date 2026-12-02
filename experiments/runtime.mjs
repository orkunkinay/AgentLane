import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { createRig } from './benchmark/rig.mjs';

const [socket, image] = process.argv.slice(2);
if (!socket || !image) throw Error('Supply the local test engine socket and pinned test image.');
const root = await mkdtemp(join(tmpdir(), 'agentlane-mixed-'));
const fixture = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<input aria-label="synthetic" style="position:absolute;left:0;top:0;width:300px;height:80px">',
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + fixture.address().port;
const client = new Client({ name: 'mixed-fixture', version: '1' });
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 30000 });
  await rig.call('close');
  const dir = join(root, 'stage'),
    file = join(root, 'runtime.json');
  new Workspace(dir, [
    { name: 'fixture', body: 'original' },
    {
      name: 'example.test.cjs',
      body: "require('node:assert/strict').equal(require('node:fs').readFileSync('fixture','utf8'),'edited concurrently')",
    },
  ]).close();
  await writeFile(
    file,
    JSON.stringify({ browser: true, workspace: dir, terminal: { socket, image } }),
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', file],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  async function call(adapter, intent, args = {}) {
    const result = await client.callTool({
      name: 'runtime_execute',
      arguments: { adapter, intent, arguments: args },
    });
    assert.ok(!result.isError, result.content[0]?.text);
    return result;
  }
  await call('browser', 'open', { url: origin + '/agent' });
  const agent = await rig.ready();
  await rig.human2.locator('input').fill('human field');
  async function point() {
    const shot = await call('browser', 'observe');
    const { frame } = JSON.parse(shot.content[1].text);
    await call('browser', 'point', { frame, x: 40, y: 30 });
    const next = await call('browser', 'observe');
    await call('browser', 'insert', {
      frame: JSON.parse(next.content[1].text).frame,
      text: 'agent field',
    });
  }
  const start = performance.now();
  const [, shell, edit] = await Promise.all([
    point(),
    call('terminal', 'run', { script: 'printf isolated' }),
    call('workspace', 'edit', { name: 'fixture', version: 1, body: 'edited concurrently' }),
  ]);
  assert.equal(JSON.parse(shell.content[0].text).stdout, 'isolated');
  assert.equal(JSON.parse(edit.content[0].text).version, 2);
  assert.equal(await agent.locator('input').inputValue(), 'agent field');
  assert.equal(await rig.human2.locator('input').inputValue(), 'human field');
  console.log(
    JSON.stringify({
      adapters: 3,
      elapsedMs: performance.now() - start,
      humanFieldPreserved: true,
    }),
  );
  const tested = await client.callTool({
    name: 'runtime_test',
    arguments: {
      entry: 'example.test.cjs',
      names: ['example.test.cjs', 'fixture'],
      breakpoint: { name: 'example.test.cjs', line: 1 },
    },
  });
  assert.ok(!tested.isError, tested.content[0].text);
  const report = JSON.parse(tested.content[0].text);
  assert.equal(report.exit, 0, report.stderr + report.stdout);
  assert.equal(report.versions.fixture, 2);
  assert.match(
    report.stdout + report.stderr,
    /\[AgentLane breakpoint\].*"name":"example.test.cjs","line":1/,
  );
  await call('browser', 'close');
} finally {
  await client.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
  await rm(root, { recursive: true, force: true });
}
