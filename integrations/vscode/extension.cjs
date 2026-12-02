const vscode = require('vscode');
const { pathToFileURL } = require('node:url');
const { basename, join } = require('node:path');

exports.activate = async function (context) {
  const load = (name) => import(pathToFileURL(join(context.extensionPath, 'runtime', name)).href);
  const { ControlRegistry } = await load('control-registry.js');
  let registry;
  const { Workspace } = await load('workspace.js');
  const { WorkspaceJobs } = await load('workspace-jobs.js');
  let workspace,
    jobs,
    generation = 0,
    sourceGrant;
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
      getChildren(parent) {
        if (parent?.agentId && registry === parent.registry) {
          return registry.history(parent.agentId).map((event) => {
            const item = new vscode.TreeItem(event.adapter + ' · ' + event.intent);
            item.description =
              event.outcome + (event.elapsed === null ? '' : ' · ' + event.elapsed + ' ms');
            return item;
          });
        }
        if (parent) return [];
        const agents = (registry?.list() || []).map((agent) => {
          const item = new vscode.TreeItem(
            agent.adapters + ' · ' + agent.id.slice(0, 8),
            vscode.TreeItemCollapsibleState.Collapsed,
          );
          item.description =
            agent.control +
            ' · ' +
            agent.heartbeat +
            ' · ' +
            Math.round(agent.rss / 1048576) +
            ' MiB';
          item.agentId = agent.id;
          item.id = agent.id;
          item.registry = registry;
          item.contextValue = 'runtime';
          item.iconPath = new vscode.ThemeIcon('server-environment');
          return item;
        });
        if (!workspace) return agents;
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
        const sample = jobs.workerStatus();
        const worker = new vscode.TreeItem(
          sample.state === 'recent'
            ? 'Worker online'
            : sample.state === 'stale'
              ? 'Worker heartbeat overdue'
              : 'Waiting for worker',
        );
        worker.description = sample.rss
          ? Math.round(sample.rss / 1048576) + ' MiB · ' + sample.admission
          : '';
        worker.iconPath = new vscode.ThemeIcon('server-process');
        return [...agents, worker, ...tasks, ...documents];
      },
    },
  });
  function refresh() {
    view.message = workspace
      ? workspace.isHeld()
        ? 'Human control · staged edits paused'
        : 'Agent control · staging enabled'
      : registry
        ? 'Runtime connections'
        : 'Select a workspace or control directory to begin.';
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
  register('registry', async () => {
    const paths = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select control directory',
    });
    if (!paths?.length) return;
    const next = new ControlRegistry(paths[0].fsPath);
    registry?.close();
    registry = next;
    refresh();
  });
  register('agent', async (item) => {
    if (!registry || registry !== item?.registry)
      throw Error('Select an active runtime connection.');
    const action = await vscode.window.showQuickPick(
      ['Pause new operations', 'Resume operations', 'Cancel connection'],
      { placeHolder: item.agentId },
    );
    if (!action) return;
    if (registry !== item.registry) throw Error('Control directory changed.');
    registry.set(
      item.agentId,
      {
        'Pause new operations': 'paused',
        'Resume operations': 'enabled',
        'Cancel connection': 'cancelled',
      }[action],
    );
    refresh();
  });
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
    sourceGrant = undefined;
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
    sourceGrant = { document, name };
    await vscode.window.showInformationMessage('Staged workspace created in ' + destination);
  });
  register('applyBuffer', async () => {
    active();
    const editor = vscode.window.activeTextEditor;
    if (!sourceGrant || editor?.document !== sourceGrant.document || sourceGrant.document.isClosed)
      throw Error('Select the original staged editor buffer in this session.');
    const selected = generation;
    const name = sourceGrant.name;
    const captured = workspace.changes(name);
    if (captured.original !== editor.document.getText())
      throw Error('Source buffer changed. Review the differences and merge manually.');
    if (captured.original === captured.body) return;
    const version = editor.document.version;
    const apply = 'Apply staged text to active buffer';
    if (
      (await vscode.window.showQuickPick([apply], {
        placeHolder: name + ' · staged version ' + captured.version,
      })) !== apply
    )
      return;
    check({ generation: selected });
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
    const choices =
      jobs.get(item.jobId).state === 'waiting_for_approval'
        ? ['review', 'cancel']
        : ['pause', 'resume', 'cancel', 'priority'];
    const action = await vscode.window.showQuickPick(choices, {
      placeHolder: item.jobId,
    });
    if (!action) return;
    check(item);
    if (action === 'review') {
      const pending = jobs.review(item.jobId);
      await showReview(pending.name, pending.current.body, pending.proposed);
      const choice = await vscode.window.showQuickPick(
        ['Approve this staged edit', 'Decline this staged edit'],
        { placeHolder: item.jobId + ' · ' + pending.name },
      );
      if (!choice) return;
      check(item);
      jobs.decide(item.jobId, pending.receipt, choice.startsWith('Approve'));
      refresh();
      return;
    }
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
    const { original, body } = workspace.changes(item.name);
    await showReview(item.name, original, body);
  });
  async function showReview(name, original, body) {
    if (snapshots.size >= 32) throw Error('Close a review before opening another.');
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
        name + ' · change review',
        { preview: true },
      );
    } catch (error) {
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
      throw error;
    }
  }
  const timer = setInterval(() => {
    if (view.visible && (workspace || registry)) refresh();
  }, 3000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  context.subscriptions.push(view, changed, {
    dispose: () => {
      workspace?.close();
      registry?.close();
    },
  });
  refresh();
};
