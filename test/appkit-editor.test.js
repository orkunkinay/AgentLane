import test from 'node:test';
import assert from 'node:assert/strict';
import { AppKitEditor } from '../src/appkit-editor.js';
import { runWorkspaceHelper } from '../src/workspace-helper.js';
const secret = 'private staged content';
const attention = { pauseGeneration: () => null, requireAdmissionFence() {} };
const workspace = {
  editorSnapshot: () => ({ body: secret, version: 1, epoch: 'a', held: false }),
  editorRevisionMatches: () => true,
};

test('native editor failures use bounded sanitized categories without committing or replaying edits', async () => {
  for (const [failure, code] of Object.entries({
    timeout: 'EDITOR_RENDER_TIMEOUT',
    unavailable: 'EDITOR_RENDER_UNAVAILABLE',
    output_limit: 'EDITOR_OUTPUT_LIMIT',
    rejected: 'EDITOR_RENDER_REJECTED',
    transport: 'EDITOR_RENDER_FAILED',
  })) {
    let calls = 0,
      edits = 0;
    const editor = new AppKitEditor(
      workspace,
      () => {
        edits++;
      },
      attention,
      async (_file, _args, options) => {
        calls++;
        assert.equal(options.timeout, 3000);
        assert.equal(options.diagnostic, true);
        return { status: failure === 'rejected' ? 1 : null, stdout: secret, failure };
      },
    );
    editor.frame = 'frame';
    editor.frameGeneration = null;
    editor.name = 'note';
    editor.epoch = 'a';
    editor.version = 1;
    editor.selection = { offset: 0, length: 0 };
    await assert.rejects(
      editor.input({ frame: 'frame', action: 'insert', text: 'replacement' }),
      (error) => {
        assert.equal(error.details.code, code);
        assert.equal(error.details.mayHaveExecuted, false);
        assert(!JSON.stringify(error.details).includes(secret));
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.equal(edits, 0);
    assert.equal(editor.frame, null);
  }
});

test('invalid native output never leaks parse context or publishes a frame', async () => {
  for (const stdout of [
    secret,
    JSON.stringify({ data: 'not PNG', top: 0, height: 760 }),
    JSON.stringify({ data: 'iVBORw0KGgoAAAAA', top: 0, height: 760 }),
    JSON.stringify({ body: secret, offset: -1 }),
  ]) {
    const editor = new AppKitEditor(
      workspace,
      () => assert.fail('unexpected write'),
      attention,
      async () => ({ status: 0, stdout }),
    );
    await assert.rejects(editor.observe('note'), (error) => {
      assert.equal(error.details.code, 'EDITOR_PROTOCOL_INVALID');
      assert(!error.message.includes(secret));
      return true;
    });
    assert.equal(editor.frame, null);
  }
});

test('a successful helper response must correspond to the observed viewport and literal edit', async () => {
  for (const [action, response] of [
    ['insert', { body: secret, offset: 2 }],
    ['insert', { body: 'AXZ', offset: 3 }],
    ['click', { offset: 2, top: 10 }],
    ['extend', { offset: 3, top: 11 }],
  ]) {
    let edits = 0;
    const editor = new AppKitEditor(
      { ...workspace, editorSnapshot: () => ({ ...workspace.editorSnapshot(), body: 'A😀Z' }) },
      () => {
        edits++;
        return { version: 2 };
      },
      attention,
      async () => ({ status: 0, stdout: JSON.stringify(response) }),
    );
    Object.assign(editor, {
      frame: 'frame',
      frameGeneration: null,
      name: 'note',
      epoch: 'a',
      version: 1,
      top: 10,
      selection: { offset: 1, length: 2 },
    });
    await assert.rejects(
      editor.input({ frame: 'frame', action, text: 'X', x: 40, y: 20 }),
      (error) => {
        assert.equal(error.details.code, 'EDITOR_PROTOCOL_INVALID');
        assert.equal(error.details.mayHaveExecuted, false);
        assert(!JSON.stringify(error.details).includes(secret));
        return true;
      },
    );
    assert.equal(editor.frame, null);
    assert.deepEqual(editor.selection, { offset: 1, length: 2 });
    assert.equal(edits, 0);
  }
});

test('optional helper diagnostics preserve existing contracts and omit process output', async () => {
  const invoke = (script, options = {}) =>
    runWorkspaceHelper(process.execPath, ['-e', script], {
      input: '',
      encoding: 'utf8',
      env: {},
      timeout: 3000,
      maxBuffer: 1024,
      diagnostic: true,
      ...options,
    });
  const rejection = await invoke("process.stdout.write('private');process.exitCode=1");
  assert.equal(rejection.failure, 'rejected');
  assert.equal(rejection.status, 1);
  const timeout = await invoke('setInterval(()=>{},1000)', { timeout: 30 });
  assert.equal(timeout.failure, 'timeout');
  assert.equal(timeout.status, null);
  const overflow = await invoke("process.stdout.write('x'.repeat(8192))");
  assert.equal(overflow.failure, 'output_limit');
  assert.equal(overflow.status, null);
  const unavailable = await runWorkspaceHelper('/does-not-exist-agentlane-fixture', [], {
    input: '',
    diagnostic: true,
    timeout: 30,
  });
  assert.equal(unavailable.failure, 'unavailable');
  assert.equal(unavailable.status, null);
  assert.deepEqual(await invoke('process.stdout.write("ok")', { diagnostic: false }), {
    status: 0,
    stdout: 'ok',
  });
});

test('unexpected helper exceptions are sanitized and do not create a frame', async () => {
  const editor = new AppKitEditor(
    workspace,
    () => assert.fail('unexpected edit'),
    attention,
    async () => {
      throw Error(secret);
    },
  );
  await assert.rejects(
    editor.observe('note'),
    (error) => error.details?.code === 'EDITOR_RENDER_FAILED' && !error.message.includes(secret),
  );
  assert.equal(editor.frame, null);
});
