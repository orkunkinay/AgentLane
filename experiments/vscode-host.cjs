const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
exports.run = async () => {
  const extension = vscode.extensions.getExtension('agentlane-local.agentlane-control');
  await extension.activate();
  await vscode.commands.executeCommand('agentlane.refresh');
  assert.ok(process.env.AGENTLANE_STATE_DIR.startsWith(process.env.AGENTLANE_EDITOR_FIXTURE + '/'));
  await vscode.commands.executeCommand('agentlane.emergencyPause');
  const marker = path.join(process.env.AGENTLANE_STATE_DIR, 'attention-paused');
  assert.ok((await fs.stat(marker)).isFile());
  await fs.unlink(marker);
  const { captureBuffer, reviewBuffer, applyReview } = require(
    path.join(extension.extensionPath, 'buffer.cjs'),
  );
  const { Workspace } = await import(
    pathToFileURL(path.join(extension.extensionPath, 'runtime', 'workspace.js')).href
  );
  const root = process.env.AGENTLANE_EDITOR_FIXTURE;
  const source = path.join(root, 'human.txt');
  await fs.writeFile(source, 'original');
  const document = await vscode.workspace.openTextDocument(source);
  const editor = await vscode.window.showTextDocument(document);
  assert.ok(await editor.edit((b) => b.insert(document.positionAt(8), ' unsaved')));
  const grant = captureBuffer(document);
  assert.equal(JSON.parse(grant.sources[1].body).unsaved, true);
  const workspace = new Workspace(path.join(root, 'stage'), grant.sources);
  try {
    const changes = [];
    const sub = vscode.window.onDidChangeActiveTextEditor(() => changes.push('editor'));
    const selection = editor.selection;
    workspace.edit('human.txt', 1, 'agent proposal');
    const before = reviewBuffer(grant, workspace);
    workspace.edit('human.txt', 2, 'reviewed proposal');
    await assert.rejects(applyReview(before, workspace), /changed/);
    assert.ok(selection.isEqual(editor.selection));
    assert.equal(document.getText(), 'original unsaved');
    assert.deepEqual(changes, []);
    sub.dispose();
    await applyReview(reviewBuffer(grant, workspace), workspace);
    assert.equal(document.getText(), 'reviewed proposal');
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), 'original unsaved');
    assert.throws(() => reviewBuffer(grant, workspace), /changed/);
    assert.equal(await fs.readFile(source, 'utf8'), 'original');
    const observation = new (require(
      path.join(extension.extensionPath, 'debug.cjs'),
    ).DebugObservation)();
    const program = path.join(root, 'synthetic-debug.cjs');
    await fs.writeFile(program, 'const fixture = 42;\nconsole.log(fixture);\n');
    let session;
    const sessions = [];
    const subscription = vscode.debug.onDidStartDebugSession((started) => {
      sessions.push(started);
      if (started.name === 'AgentLane synthetic debugger') session = started;
    });
    try {
      assert.ok(
        await vscode.debug.startDebugging(
          undefined,
          {
            name: 'AgentLane synthetic debugger',
            type: 'pwa-node',
            request: 'launch',
            program,
            cwd: root,
            stopOnEntry: true,
            runtimeExecutable: process.env.AGENTLANE_FIXTURE_NODE,
            console: 'internalConsole',
            internalConsoleOptions: 'neverOpen',
          },
          { suppressDebugToolbar: true, suppressDebugStatusbar: true, suppressDebugView: true },
        ),
      );
      let stack;
      const deadline = performance.now() + 15000;
      while (performance.now() < deadline && !stack) {
        try {
          const paused = sessions.find((s) => observation.pauses.has(s));
          if (paused) {
            session = paused;
            stack = await observation.snapshot(session);
          }
        } catch (e) {
          if (!e.message.startsWith('Pause a local')) throw e;
        }
        if (!stack) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(
        stack?.frames.some((frame) => frame.source === 'synthetic-debug.cjs' && frame.line === 1),
        'Missing paused fixture frame ' +
          JSON.stringify({ types: sessions.map((s) => s.type), stack }),
      );
      // VS Code reveals its debug source asynchronously after the operator starts debugging.
      const sourceDeadline = performance.now() + 5000;
      while (
        vscode.window.activeTextEditor?.document.uri.fsPath !== vscode.Uri.file(program).fsPath &&
        performance.now() < sourceDeadline
      )
        await new Promise((r) => setTimeout(r, 30));
      const beforeEditor = vscode.window.activeTextEditor;
      assert.equal(path.basename(beforeEditor?.document.uri.fsPath ?? ''), 'synthetic-debug.cjs');
      const second = await observation.snapshot(session);
      assert.deepEqual(second, stack);
      assert.equal(vscode.window.activeTextEditor, beforeEditor);
    } finally {
      if (session) await vscode.debug.stopDebugging(session);
      subscription.dispose();
      observation.dispose();
    }
    await fs.writeFile(
      path.join(root, 'verified.json'),
      JSON.stringify({
        version: vscode.version,
        debugStack: true,
        unsaved: true,
        undo: true,
        focusChanges: changes.length,
      }),
    );
  } finally {
    workspace.close();
  }
};
