import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';

test('workspace stdio rejects misplaced or misspelled review controls before creating jobs', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'al-workspace-intent-'));
  const directory = join(home, 'workspace');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const jobs = new WorkspaceJobs(workspace);
  const client = new Client({ name: 'intent-fixture', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        resolve('test/fixtures/workspace-resources.mjs'),
        resolve('src/workspace-mcp.js'),
        directory,
      ],
      env: {
        HOME: home,
        AGENTLANE_STATE_DIR: home,
        AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(home, 'samples'),
      },
    }),
  );
  const step = { name: 'note', version: 1, body: 'after' };
  for (const arguments_ of [
    { id: 'typo', steps: [{ ...step, reveiw: true }] },
    { id: 'misplaced', steps: [step], review: true },
    { id: 'private', steps: [step], PRIVATE_FIXTURE_FIELD: true },
  ]) {
    const result = await client.callTool({ name: 'job_submit', arguments: arguments_ });
    if (!result.isError) {
      jobs.tick();
      assert.fail(
        'Unexpected accepted job ' +
          JSON.stringify({
            job: jobs.get(arguments_.id),
            document: workspace.read('note'),
          }),
      );
    }
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIXTURE_FIELD/);
    assert.throws(() => jobs.get(arguments_.id), /Unknown job/);
  }
  const valid = await client.callTool({
    name: 'job_submit',
    arguments: { id: 'reviewed', steps: [{ ...step, review: true }] },
  });
  assert(!valid.isError, JSON.stringify(valid));
  assert.equal(jobs.tick(), true);
  assert.equal(jobs.get('reviewed').state, 'waiting_for_approval');
  assert.deepEqual({ ...workspace.read('note') }, { body: 'before', version: 1 });
});

test('editor stdio rejects ignored action fields before invoking the synthetic editor', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'al-editor-intent-'));
  const directory = join(home, 'workspace');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const preload = join(home, 'editor.mjs');
  const witness = join(home, 'invoked');
  const editorUrl = new URL('../src/appkit-editor.js', import.meta.url).href;
  await writeFile(
    preload,
    `
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    import {AppKitEditor,editorBinary} from ${JSON.stringify(editorUrl)};
    const exists = fs.existsSync;
    fs.existsSync = (path) => path === editorBinary || exists(path);
    syncBuiltinESMExports();
    Object.defineProperty(process,'platform',{value:'darwin'});
    AppKitEditor.prototype.input = async function () {
      fs.appendFileSync(${JSON.stringify(witness)}, 'invoked');
      return {synthetic:true};
    };
  `,
  );
  const client = new Client({ name: 'editor-intent', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        resolve('test/fixtures/workspace-resources.mjs'),
        '--import',
        preload,
        resolve('src/workspace-mcp.js'),
        directory,
      ],
      env: {
        HOME: home,
        AGENTLANE_STATE_DIR: home,
        AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(home, 'samples'),
      },
    }),
  );
  const frame = '00000000-0000-4000-8000-000000000001';
  for (const args of [
    { frame, action: 'insert' },
    { frame, action: 'click', y: 1 },
    { frame, action: 'extend', x: 2 },
    { frame, action: 'insert', text: 'draft', x: 1 },
    { frame, action: 'click', x: 1, y: 1, text: 'ignored' },
    { frame, action: 'insert', text: 'draft', review: true },
  ]) {
    const result = await client.callTool({ name: 'workspace_editor_input', arguments: args });
    assert.equal(result.isError, true, JSON.stringify(result));
    await assert.rejects(readFile(witness), { code: 'ENOENT' });
  }
  const valid = await client.callTool({
    name: 'workspace_editor_input',
    arguments: { frame, action: 'insert', text: 'draft' },
  });
  assert(!valid.isError, JSON.stringify(valid));
  assert.equal(await readFile(witness, 'utf8'), 'invoked');
});
