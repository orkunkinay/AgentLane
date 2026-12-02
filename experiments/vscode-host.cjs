const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
exports.run = async () => {
  const extension = vscode.extensions.getExtension('agentlane-local.agentlane-control');
  await extension.activate();
  await vscode.commands.executeCommand('agentlane.refresh');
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
    await fs.writeFile(
      path.join(root, 'verified.json'),
      JSON.stringify({
        version: vscode.version,
        unsaved: true,
        undo: true,
        focusChanges: changes.length,
      }),
    );
  } finally {
    workspace.close();
  }
};
