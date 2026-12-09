import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { attentionControl } from '../src/attention-control.js';
import { createRig } from './benchmark/rig.mjs';

const root = await mkdtemp(join(tmpdir(), 'agentlane-adapter-pause-'));
const events = new EventEmitter();
let commits = 0;
const fixture = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/commit') {
    commits++;
    events.emit('commit');
    res.end('saved');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><style>button{position:absolute;left:20px;top:80px;width:150px;height:40px}</style>
    <input aria-label="synthetic"><button onclick="fetch('/commit',{method:'POST',keepalive:true})">Save</button>`);
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixture.address().port}`;
const directory = join(root, 'workspace');
const workspace = new Workspace(directory, [{ name: 'task', body: 'before' }]);
const clients = [];
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 30000 });
  await rig.call('close');
  await rig.human2.locator('input').fill('human fixture');
  async function connect(adapter, config) {
    const file = join(root, adapter + '.json');
    await writeFile(file, JSON.stringify({ [adapter]: config }), { mode: 0o600 });
    const client = new Client({ name: adapter + '-fixture', version: '1' });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/runtime-mcp.js', file],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
      }),
    );
    return (intent, args = {}) =>
      client.callTool({
        name: 'runtime_execute',
        arguments: { adapter, intent, arguments: args },
      });
  }
  const [browser, staged] = await Promise.all([
    connect('browser', true),
    connect('workspace', directory),
  ]);
  const checked = async (answer) => {
    const value = await answer;
    assert.ok(!value.isError, value.content[0]?.text);
    return value;
  };
  const opened = await checked(browser('open', { url: origin + '/agent' }));
  const frame = async () => JSON.parse((await checked(browser('observe'))).content[1].text).frame;
  const point = (frame) => browser('point', { frame, x: 90, y: 99 });
  const edit = () => staged('edit', { name: 'task', version: 1, body: 'after' });
  const priorFrame = await frame();

  const pauseAt = performance.now();
  assert.equal(attentionControl('pause', rig.bridgeState), true);
  const refused = await Promise.all([point(priorFrame), edit()]);
  for (const response of refused) {
    assert.ok(response.isError);
    assert.match(response.content[0].text, /suspended/i);
  }
  const twoRefusalsMs = performance.now() - pauseAt;
  assert.equal(commits, 0);
  assert.deepEqual({ ...workspace.read('task') }, { body: 'before', version: 1 });
  await checked(staged('observe', { name: 'task' }));

  const resumeAt = performance.now();
  assert.equal(attentionControl('resume', rig.bridgeState), false);
  const observedCommit = once(events, 'commit', { signal: AbortSignal.timeout(10000) });
  await Promise.all([checked(frame().then(point)), checked(edit()), observedCommit]);
  const resumedEffectsMs = performance.now() - resumeAt;
  assert.deepEqual({ ...workspace.read('task') }, { body: 'after', version: 2 });
  assert.equal(commits, 1);
  assert.equal(await rig.human2.locator('input').inputValue(), 'human fixture');
  const before = JSON.parse(opened.content[0].text);
  const after = JSON.parse((await checked(browser('open', { action: 'status' }))).content[0].text);
  assert.ok(after.surface?.id);
  assert.equal(after.surface.id, before.id);
  await checked(browser('close'));
  console.log(
    JSON.stringify({
      clients: 2,
      pausedRefusals: refused.length,
      pausedEffects: 0,
      resumedEffects: 2,
      twoRefusalsMs: Math.round(twoRefusalsMs),
      resumedEffectsMs: Math.round(resumedEffectsMs),
      sameSurface: true,
      syntheticHumanFieldPreserved: true,
    }),
  );
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
  workspace.close();
  await rig?.close();
  await new Promise((resolve) => fixture.close(resolve));
  await rm(root, { recursive: true, force: true });
}
