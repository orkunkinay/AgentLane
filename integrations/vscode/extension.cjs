const vscode = require('vscode');
const { pathToFileURL } = require('node:url');
const { basename, join } = require('node:path');

exports.activate = async function (context) {
  const load = (name) => import(pathToFileURL(join(context.extensionPath, 'runtime', name)).href);
  const { Workspace } = await load('workspace.js');
  const { WorkspaceJobs } = await load('workspace-jobs.js');
  let workspace,
    jobs,
    generation = 0;
  const changed = new vscode.EventEmitter();
  const active = () => {
    if (!workspace) throw Error('Select an initialized AgentLane workspace first.');
  };
  const check = (item) => {
    active();
    if (item?.generation !== generation)
      throw Error('Workspace selection changed. Refresh and select again.');
  };
  const view = vscode.window.createTreeView('agentlane.work', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: (item) => item,
      getChildren() {
        if (!workspace) return [];
        const documents = workspace.list().map(({ name, version }) => {
          const item = new vscode.TreeItem(name);
          item.description = 'version ' + version;
          item.generation = generation;
          item.name = name;
          item.command = {
            command: 'agentlane.preview',
            title: 'Inspect staged changes',
            arguments: [item],
          };
          item.iconPath = new vscode.ThemeIcon('file');
          return item;
        });
        const tasks = jobs.list().map((job) => {
          const item = new vscode.TreeItem(job.id);
          item.description = job.state + ' · ' + job.progress + '/' + job.total;
          item.tooltip = job.error || 'Priority ' + job.priority;
          item.contextValue = 'job';
          item.generation = generation;
          item.jobId = job.id;
          item.iconPath = new vscode.ThemeIcon('tasklist');
          return item;
        });
        return [...tasks, ...documents];
      },
    },
  });
  function refresh() {
    view.message = workspace
      ? workspace.isHeld()
        ? 'Human control · staged edits paused'
        : 'Agent control · staging enabled'
      : 'Select an initialized workspace to inspect jobs and documents.';
    changed.fire();
  }
  const register = (name, fn) =>
    context.subscriptions.push(
      vscode.commands.registerCommand('agentlane.' + name, async (...args) => {
        try {
          await fn(...args);
        } catch (error) {
          await vscode.window.showErrorMessage(error.message);
        }
      }),
    );
  register('select', async () => {
    const paths = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Inspect AgentLane workspace',
    });
    if (!paths?.length) return;
    select(new Workspace(paths[0].fsPath));
  });
  function select(next) {
    let nextJobs;
    try {
      nextJobs = new WorkspaceJobs(next);
    } catch (e) {
      next.close();
      throw e;
    }
    workspace?.close();
    workspace = next;
    jobs = nextJobs;
    generation++;
    refresh();
  }
  register('stageBuffer', async () => {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== 'file')
      throw Error('Open a local text file to stage a copy.');
    const parent = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Create private staged copy here',
    });
    if (!parent?.length) return;
    if (document.isClosed || vscode.window.activeTextEditor?.document !== document)
      throw Error('Active document changed. Select the document again.');
    const name = basename(document.uri.fsPath);
    const destination = join(parent[0].fsPath, 'agentlane-' + require('node:crypto').randomUUID());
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
    select(
      new Workspace(destination, [
        { name, body: document.getText() },
        { name: metaName, body: JSON.stringify(metadata, null, 2) },
      ]),
    );
    await vscode.window.showInformationMessage('Staged workspace created in ' + destination);
  });
  register('refresh', refresh);
  register('ownership', async () => {
    active();
    const selected = generation;
    const held = workspace.isHeld();
    const choice = held ? 'Return control to agent' : 'Take over workspace';
    if (
      (await vscode.window.showQuickPick([choice], {
        placeHolder: 'Change staged workspace ownership',
      })) !== choice
    )
      return;
    check({ generation: selected });
    workspace.hold(!held);
    refresh();
  });
  register('control', async (item) => {
    check(item);
    const action = await vscode.window.showQuickPick(['pause', 'resume', 'cancel', 'priority'], {
      placeHolder: item.jobId,
    });
    if (!action) return;
    const priority =
      action === 'priority'
        ? await vscode.window.showQuickPick(Array.from({ length: 11 }, (_, i) => String(i - 5)))
        : undefined;
    if (action === 'priority' && priority === undefined) return;
    check(item);
    jobs.control(item.jobId, action, Number(priority));
    refresh();
  });
  const snapshots = new Map();
  const scheme = 'agentlane-review';
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) {
        return snapshots.get(uri.toString()) ?? '';
      },
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => snapshots.delete(doc.uri.toString())),
  );
  register('preview', async (item) => {
    check(item);
    if (snapshots.size >= 32) throw Error('Close a review before opening another.');
    const { original, body } = workspace.changes(item.name);
    const token = require('node:crypto').randomUUID();
    const before = vscode.Uri.from({ scheme, path: '/' + token + '/imported' });
    const after = vscode.Uri.from({ scheme, path: '/' + token + '/staged' });
    snapshots.set(before.toString(), original);
    snapshots.set(after.toString(), body);
    try {
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        item.name + ' · imported ↔ staged',
        { preview: true },
      );
    } catch (error) {
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
      throw error;
    }
  });
  context.subscriptions.push(view, changed, { dispose: () => workspace?.close() });
  refresh();
};
