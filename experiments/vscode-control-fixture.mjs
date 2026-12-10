import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export async function openControlFixture(root, source, { staged = false } = {}) {
  const extensionPath = join(root, 'control-center');
  if (staged) {
    execFileSync(process.execPath, [join(source, 'scripts/stage-vscode.mjs'), extensionPath], {
      cwd: source,
    });
  } else {
    cpSync(join(source, 'integrations/vscode'), extensionPath, { recursive: true });
    symlinkSync(join(source, 'src'), join(extensionPath, 'runtime'), 'dir');
  }
  mkdirSync(join(extensionPath, 'node_modules/vscode'), { recursive: true });
  writeFileSync(join(extensionPath, 'node_modules/vscode/index.js'), '');

  const context = { extensionPath, subscriptions: [] };
  const disposable = { dispose() {} };
  const commands = new Map();
  const errors = [];
  const models = [];
  let tree, onMessage, selectedPath;
  let pick = (choices) => choices[0];
  const execute = (name, ...args) => commands.get(name)(...args);
  const vscode = {
    debug: { registerDebugAdapterTrackerFactory: () => disposable },
    EventEmitter: class {
      fire() {}
      dispose() {}
    },
    TreeItem: class {
      constructor(label) {
        this.label = label;
      }
    },
    ThemeIcon: class {},
    Uri: { from: ({ scheme, path }) => scheme + ':' + path },
    TreeItemCollapsibleState: { Collapsed: 1 },
    ViewColumn: { Active: 1 },
    workspace: {
      registerTextDocumentContentProvider: () => disposable,
      onDidCloseTextDocument: () => disposable,
    },
    commands: {
      registerCommand(name, run) {
        commands.set(name, run);
        return disposable;
      },
      executeCommand: (name, ...args) =>
        name === 'vscode.diff' ? undefined : execute(name, ...args),
    },
    window: {
      createTreeView(_, options) {
        tree = options.treeDataProvider;
        return { ...disposable, visible: false };
      },
      createWebviewPanel() {
        return {
          ...disposable,
          visible: true,
          webview: {
            postMessage(model) {
              models.push(model);
            },
            onDidReceiveMessage(fn) {
              onMessage = fn;
            },
          },
          onDidChangeViewState() {},
          onDidDispose() {},
        };
      },
      async showOpenDialog() {
        return [{ fsPath: selectedPath }];
      },
      async showQuickPick(choices) {
        return pick(choices);
      },
      async showErrorMessage(message) {
        errors.push(message);
      },
    },
  };
  const require = createRequire(join(extensionPath, 'extension.cjs'));
  const mockPath = require.resolve('vscode');
  require('vscode');
  require.cache[mockPath].exports = vscode;
  function close() {
    for (const subscription of context.subscriptions) subscription.dispose();
    delete require.cache[mockPath];
  }
  try {
    await require('./extension.cjs').activate(context);
  } catch (error) {
    close();
    throw error;
  }
  return {
    errors,
    models,
    tree,
    close,
    execute: (name, ...args) => execute('agentlane.' + name, ...args),
    select(name, path) {
      selectedPath = path;
      return execute('agentlane.' + name);
    },
    setPicker(fn) {
      pick = fn;
    },
    send: (message) => onMessage(message),
    async showDashboard() {
      await execute('agentlane.dashboard');
      await onMessage({ type: 'ready' });
    },
  };
}
