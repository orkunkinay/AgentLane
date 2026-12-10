const vscode = require('vscode');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

exports.dashboard = function dashboard(source, perform) {
  let panel,
    ready = false,
    signature = '',
    revision = 0,
    actions = new Map(),
    tokens = new Map(),
    ownership,
    selected;
  function refresh() {
    if (!ready || !panel?.visible) return;
    let model;
    try {
      model = source(selected);
    } catch {
      model = { status: 'Runtime data unavailable', sections: [], preview: null };
    }
    const handlers = new Map();
    const nextTokens = new Map();
    const sections = model.sections.map((s) => ({
      ...s,
      rows: s.rows.map((row) => {
        const { label, detail, button, action, binding } = row;
        if (!button || !action || !binding) return { label, detail };
        const key = JSON.stringify([s.name, action.command, binding]);
        const token = nextTokens.get(key) ?? tokens.get(key) ?? randomBytes(16).toString('hex');
        nextTokens.set(key, token);
        handlers.set(token, action);
        return { label, detail, button, token };
      }),
    }));
    const data = {
      status: model.status, sections, preview: model.preview,
      ownershipAvailable: Boolean(model.ownership),
    };
    const sig = JSON.stringify([model.scope, data]);
    if (sig === signature) return;
    signature = sig;
    actions = handlers;
    tokens = nextTokens;
    ownership = model.ownership;
    void panel.webview.postMessage({ revision: ++revision, ...data });
  }
  function show() {
    if (panel) {
      panel.reveal();
      return;
    }
    panel = vscode.window.createWebviewPanel(
      'agentlane.dashboard',
      'AgentLane Control Center',
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: false },
    );
    const nonce = randomBytes(24).toString('base64');
    const shown = panel;
    panel.webview.html = readFileSync(join(__dirname, 'dashboard.html'), 'utf8').replaceAll(
      '{NONCE}',
      nonce,
    );
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (panel !== shown) return;
      if (msg?.type === 'ready') {
        ready = true;
        signature = '';
        refresh();
        return;
      }
      if (!ready || !shown.visible || msg?.type !== 'act' || msg.revision !== revision) return;
      if (
        [
          'emergencyPause',
          'emergencyResume',
          'select',
          'registry',
          'selectQueue',
        ].includes(msg.key)
      ) {
        await vscode.commands.executeCommand('agentlane.' + msg.key);
      } else if (msg.key === 'ownership') {
        if (ownership) await vscode.commands.executeCommand('agentlane.ownership', ownership);
      } else if (msg.key === 'hidePreview') selected = undefined;
      else {
        const action = actions.get(msg.key);
        if (!action) return;
        if (action.preview) selected = action.preview;
        else await perform(action);
      }
      refresh();
    });
    panel.onDidChangeViewState(() => refresh());
    panel.onDidDispose(() => {
      panel = undefined;
      ready = false;
      actions.clear();
      tokens.clear();
      ownership = undefined;
      selected = undefined;
    });
  }
  return { show, refresh, dispose: () => panel?.dispose() };
};
