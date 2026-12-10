import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { editorBinary } from '../src/appkit-editor.js';
import { Workspace } from '../src/workspace.js';

assert(
  process.platform === 'darwin' && existsSync(editorBinary),
  'Build the offscreen AppKit editor first.',
);
const root = await mkdtemp(join(tmpdir(), 'al-appkit-pause-'));
const directory = join(root, 'work');
const config = join(root, 'config.json');
const preload = join(root, 'hold-render.mjs');
const arm = join(root, 'arm');
const reached = join(root, 'rendered');
const release = join(root, 'release');
const clients = [];
const probeRevision = process.argv.includes('--workspace-revision');
const workspace = new Workspace(
  directory,
  ['insert', 'selection'].map((name) => ({ name, body: 'first\nsecond\n' })),
);
function pauseCycle() {
  assert.equal(attentionControl('pause', root), true);
  assert.equal(attentionControl('resume', root), false);
}
async function connect(direct = false) {
  const client = new Client({ name: 'appkit-pause-fixture', version: '1' });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: direct
        ? ['--import', preload, 'src/workspace-mcp.js', directory]
        : ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  return {
    close: () => client.close(),
    read: (name) => client.callTool({ name: 'workspace_read', arguments: { name } }),
    compare: (name) => client.callTool({ name: 'workspace_diff', arguments: { name } }),
    edit: (name, version, body) =>
      client.callTool({ name: 'workspace_edit', arguments: { name, version, body } }),
    view: (name) =>
      direct
        ? client.callTool({ name: 'workspace_editor_observe', arguments: { name } })
        : client.callTool({
            name: 'runtime_execute',
            arguments: { adapter: 'workspace', intent: 'editorView', arguments: { name } },
          }),
    input: (args) =>
      direct
        ? client.callTool({ name: 'workspace_editor_input', arguments: args })
        : client.callTool({
            name: 'runtime_execute',
            arguments: { adapter: 'workspace', intent: 'editorInput', arguments: args },
          }),
  };
}
function observation(result) {
  assert(!result.isError, result.content[0].text);
  assert.equal(result.content[0].type, 'image');
  return JSON.parse(result.content[1].text);
}
async function holdRender(action, run, { interrupt = pauseCycle, read, contend } = {}) {
  await Promise.all([rm(release, { force: true }), rm(reached, { force: true })]);
  await writeFile(arm, action, { mode: 0o600 });
  const pending = run();
  try {
    const deadline = performance.now() + 3500;
    while (!existsSync(reached) && performance.now() < deadline) await delay(10);
    assert(existsSync(reached), 'The native renderer did not reach the requested boundary.');
    let readMeasurement;
    if (read) {
      const readStart = performance.now();
      let released = false;
      const finish = delay(350).then(async () => {
        await interrupt();
        released = true;
        await writeFile(release, '');
      });
      const document = await read();
      assert(!document.isError, document.content[0].text);
      readMeasurement = {
        readDuringRender: !released,
        readMs: performance.now() - readStart,
      };
      await contend();
      await finish;
    } else await interrupt();
    const start = performance.now();
    await writeFile(release, '');
    const result = await pending;
    return {
      accepted: !result.isError,
      ...readMeasurement,
      code: result.structuredContent?.code,
      responseMs: performance.now() - start,
      ...(action === 'observe' && !result.isError ? { version: observation(result).version } : {}),
    };
  } finally {
    await writeFile(release, '');
  }
}
try {
  await writeFile(config, JSON.stringify({ workspace: directory }), { mode: 0o600 });
  await writeFile(
    preload,
    `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { AppKitEditor } from ${JSON.stringify(import.meta.resolve('../src/appkit-editor.js'))};
const render = AppKitEditor.prototype.render;
AppKitEditor.prototype.render = async function(request, signal) {
  const actual = await render.call(this, request, signal);
  if (!existsSync(${JSON.stringify(release)}) && existsSync(${JSON.stringify(arm)}) &&
      readFileSync(${JSON.stringify(arm)}, 'utf8') === request.action) {
    writeFileSync(${JSON.stringify(reached)}, '');
    const deadline = performance.now() + 4000;
    while (!existsSync(${JSON.stringify(release)})) {
      if (performance.now() >= deadline) throw Error('Renderer fixture did not release.');
      await delay(5);
    }
  }
  return actual;
};
`,
    { mode: 0o600 },
  );

  const first = await connect();
  const { frame } = observation(await first.view('insert'));
  pauseCycle();
  const start = performance.now();
  const stale = await first.input({ frame, action: 'insert', text: 'stale:' });
  const refusalMs = performance.now() - start;
  const staleWrite = workspace.read('insert').body.startsWith('stale:');
  const oldProcessFrame = observation(await first.view('insert')).frame;
  await first.close();
  const next = await connect();
  const reconnected = await next.input({
    frame: oldProcessFrame,
    action: 'insert',
    text: 'wrong:',
  });
  const fresh = observation(await next.view('insert')).frame;
  const accepted = await next.input({ frame: fresh, action: 'insert', text: 'fresh:' });
  assert(!accepted.isError, accepted.content[0].text);
  const after = workspace.read('insert');

  const render = await connect(true);
  const read = () => render.read('selection');
  const contend = async (frame) => {
    const contenders = await Promise.all([
      render.view('insert'),
      render.compare('selection'),
      render.input({ frame, action: 'insert', text: 'contending:' }),
    ]);
    for (const contender of contenders) {
      assert.equal(contender.structuredContent?.code, 'RESOURCE_BUSY');
      assert.equal(contender.structuredContent?.retrySafe, true);
    }
  };
  const beforeCapture = observation(await render.view('selection')).frame;
  const interruptedCapture = await holdRender('observe', () => render.view('selection'), {
    read,
    contend: () => contend(beforeCapture),
  });
  const key = observation(await render.view('selection')).frame;
  const interruptedSelection = await holdRender(
    'hit',
    () => render.input({ frame: key, action: 'click', x: 17, y: 40 }),
    { read, contend: () => contend(key) },
  );
  const insertFrame = observation(await render.view('selection')).frame;
  const interruptedInsert = await holdRender(
    'insert',
    () => render.input({ frame: insertFrame, action: 'insert', text: 'interrupted:' }),
    { read, contend: () => contend(insertFrame) },
  );
  assert.equal(workspace.read('selection').version, 1);
  const selectionOffset = observation(await render.view('selection')).selection.offset;
  console.log(
    JSON.stringify({
      staleAccepted: !stale.isError,
      staleCode: stale.structuredContent?.code,
      refusalMs,
      staleWrite,
      reconnectedRefused: Boolean(reconnected.isError),
      reconnectedCode: reconnected.structuredContent?.code,
      finalVersion: after.version,
      freshWrite: after.body.startsWith('fresh:'),
      interruptedCapture,
      interruptedSelection,
      interruptedInsert,
      selectionOffset,
    }),
  );
  assert.equal(stale.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.equal(stale.structuredContent?.mayHaveExecuted, false);
  assert.equal(staleWrite, false);
  assert.equal(reconnected.structuredContent?.code, 'OBSERVATION_REQUIRED');
  assert.deepEqual({ ...after }, { body: 'fresh:first\nsecond\n', version: 2 });
  assert.equal(interruptedCapture.code, 'OPERATION_CANCELLED');
  assert.equal(interruptedSelection.code, 'OPERATION_CANCELLED');
  assert.equal(interruptedInsert.code, 'OPERATION_CANCELLED');
  for (const result of [interruptedCapture, interruptedSelection, interruptedInsert])
    assert.equal(result.readDuringRender, true);
  assert.equal(selectionOffset, 0);
  if (probeRevision) {
    const versionBefore = workspace.read('selection').version;
    const oldCapture = await holdRender('observe', () => render.view('selection'), {
      interrupt: async () => {
        const edit = await render.edit('selection', versionBefore, 'new first\nsecond\n');
        assert(!edit.isError, edit.content[0].text);
      },
    });
    const current = observation(await render.view('selection'));
    const oldSelection = await holdRender(
      'hit',
      () => render.input({ frame: current.frame, action: 'click', x: 17, y: 40 }),
      {
        interrupt: () => {
          workspace.hold(true);
          workspace.hold(false);
        },
      },
    );
    const nextView = observation(await render.view('selection'));
    console.log(
      JSON.stringify({
        oldCapture,
        oldSelection,
        newVersion: nextView.version,
        caret: nextView.selection.offset,
      }),
    );
    assert.equal(oldCapture.code, 'OBSERVATION_REQUIRED');
    assert.equal(oldSelection.code, 'OBSERVATION_REQUIRED');
    assert.equal(nextView.version, versionBefore + 1);
    assert.equal(nextView.selection.offset, 0);
  }
} finally {
  await writeFile(release, '');
  await Promise.allSettled(clients.map((client) => client.close()));
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
