const vscode = require('vscode');
const { basename } = require('node:path');

exports.captureBuffer = function (document) {
  if (
    document.uri.scheme !== 'file' ||
    document.isClosed ||
    vscode.window.activeTextEditor?.document !== document
  )
    throw Error('Select the original local editor buffer.');
  const name = basename(document.uri.fsPath);
  const diagnostics = vscode.languages
    .getDiagnostics(document.uri)
    .slice(0, 64)
    .map((d) => ({
      message: d.message.slice(0, 256),
      severity: d.severity,
      line: d.range.start.line + 1,
      column: d.range.start.character + 1,
    }));
  const metadata = {
    sourceVersion: document.version,
    unsaved: document.isDirty,
    language: document.languageId,
    diagnostics,
  };
  const metaName = name === 'diagnostics.json' ? 'editor-diagnostics.json' : 'diagnostics.json';
  return {
    name,
    document,
    version: document.version,
    sources: [
      { name, body: document.getText() },
      { name: metaName, body: JSON.stringify(metadata, null, 2) },
    ],
  };
};

exports.reviewBuffer = function (grant, workspace) {
  const editor = vscode.window.activeTextEditor;
  if (!grant || editor?.document !== grant.document || grant.document.isClosed)
    throw Error('Select the original staged editor buffer in this session.');
  const captured = workspace.changes(grant.name);
  if (editor.document.version !== grant.version || editor.document.getText() !== captured.original)
    throw Error('Source buffer changed. Review the differences and merge manually.');
  return { editor, captured, name: grant.name, version: grant.version };
};

exports.applyReview = async function (review, workspace) {
  const { editor, captured, name, version } = review;
  if (
    vscode.window.activeTextEditor !== editor ||
    editor.document.version !== version ||
    workspace.read(name).version !== captured.version
  )
    throw Error('Source or staged version changed during review.');
  const ok = await editor.edit(
    (builder) => {
      const doc = editor.document;
      builder.replace(
        new vscode.Range(doc.positionAt(0), doc.positionAt(captured.original.length)),
        captured.body,
      );
    },
    { undoStopBefore: true, undoStopAfter: true },
  );
  if (!ok) throw Error('Editor rejected the versioned change. Review the active buffer.');
};
