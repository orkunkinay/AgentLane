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
    const sections = model.sections.map((s) => ({
      ...s,
      rows: s.rows.map((r, i) => {
        const token = s.name + '/' + i;
        if (r.action) handlers.set(token, r.action);
        return { label: r.label, detail: r.detail, button: r.button, token };
      }),
    }));
    const data = { status: model.status, sections, preview: model.preview };
    const sig = JSON.stringify(data);
    actions = handlers;
    if (sig === signature) return;
    signature = sig;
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
    panel.webview.html = readFileSync(join(__dirname, 'dashboard.html'), 'utf8').replaceAll(
      '{NONCE}',
      nonce,
    );
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg?.type === 'ready') {
        ready = true;
        signature = '';
        refresh();
        return;
      }
      if (msg?.type !== 'act' || msg.revision !== revision) return;
      if (
        [
          'emergencyPause',
          'emergencyResume',
          'select',
          'registry',
          'selectQueue',
          'ownership',
        ].includes(msg.key)
      ) {
        await vscode.commands.executeCommand('agentlane.' + msg.key);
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
      selected = undefined;
    });
  }
  return { show, refresh, dispose: () => panel?.dispose() };
};
