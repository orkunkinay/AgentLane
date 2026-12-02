const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
exports.run = async () => {
  const root = process.env.AGENTLANE_EDITOR_FIXTURE;
  const doc = await vscode.workspace.openTextDocument({
    content: 'Foreground editing\n',
    language: 'plaintext',
  });
  const editor = await vscode.window.showTextDocument(doc);
  const events = [];
  const listener = vscode.window.onDidChangeActiveTextEditor(() => events.push('editor'));
  const focus = vscode.window.onDidChangeWindowState((state) => {
    if (!state.focused) events.push('lost focus');
  });
  try {
    let expected = doc.getText();
    const trials = [];
    for (let i = 0; i < 4; i++) {
      const file = (suffix) => path.join(root, i + '-' + suffix);
      await fs.writeFile(file('ready'), '');
      const until = performance.now() + 45000;
      while (true) {
        try {
          await fs.stat(file('start'));
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (performance.now() > until) throw Error('Workload coordinator timed out.');
        await delay(20);
      }
      assert.ok(vscode.window.state.focused, 'Fixture editor must own the foreground.');
      const samples = [];
      for (let n = 0; n < 50; n++) {
        const start = performance.now();
        assert.ok(await editor.edit((b) => b.insert(doc.positionAt(expected.length), 'x')));
        samples.push(performance.now() - start);
        expected += 'x';
        assert.equal(doc.getText(), expected);
        await delay(30);
      }
      trials.push(samples);
      await fs.writeFile(file('done'), '');
    }
    assert.deepEqual(events, []);
    await fs.writeFile(
      path.join(root, 'verified.json'),
      JSON.stringify({ version: vscode.version, editorChangeEvents: events.length, trials }),
    );
  } finally {
    listener.dispose();
    focus.dispose();
  }
};
