import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
const root = await mkdtemp(join(tmpdir(), 'al-panel-')),
  dir = join(root, 'work'),
  state = join(root, 'state');
const workspace = new Workspace(dir, [{ name: 'draft.txt', body: 'Draft for review' }]);
new WorkspaceJobs(workspace).submit('review-draft', [
  { name: 'draft.txt', version: 1, body: 'Updated draft', review: true },
]);
const control = join(root, 'control');
new ControlRegistry(control, true).close();
const config = join(root, 'runtime.json');
await writeFile(config, JSON.stringify({ control, workspace: dir }));
const runtime = new Client({ name: 'dashboard-test', version: '1' });
await runtime.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['src/runtime-mcp.js', config],
    env: { AGENTLANE_STATE_DIR: state },
  }),
);
const result = await runtime.callTool({
  name: 'runtime_execute',
  arguments: { adapter: 'workspace', intent: 'observe', arguments: { name: 'draft.txt' } },
});
assert.ok(!result.isError);
const assistance = await runtime.callTool({
  name: 'runtime_request_assistance',
  arguments: { adapter: 'workspace', id: 'review-draft', reason: 'manual_review' },
});
assert.ok(!assistance.isError);
const ext = execFileSync(process.execPath, ['scripts/stage-vscode.mjs'], {
  encoding: 'utf8',
}).trim();
await mkdir(join(root, 'profile', 'User'), { recursive: true });
await writeFile(
  join(root, 'profile', 'User', 'settings.json'),
  JSON.stringify({
    'workbench.startupEditor': 'none',
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
  }),
);
const child = spawn(
  '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
  [
    '--remote-debugging-pipe',
    '--user-data-dir=' + join(root, 'profile'),
    '--extensions-dir=' + join(root, 'extensions'),
    '--skip-welcome',
    '--skip-release-notes',
    '--extensionDevelopmentPath=' + ext,
    '--extensionTestsPath=' + resolve('experiments/dashboard-host.cjs'),
  ],
  {
    env: {
      ...process.env,
      AGENTLANE_WORKSPACE_DIR: dir,
      AGENTLANE_CONTROL_DIR: control,
      AGENTLANE_STATE_DIR: state,
      AGENTLANE_EDITOR_FIXTURE: root,
    },
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  },
);
const done = once(child, 'exit'),
  awaiting = new Map();
const worlds = new Map();
let serial = 0,
  buffer = '';
child.stdio[4].setEncoding('utf8');
child.stdio[4].on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const row = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (row.method === 'Runtime.executionContextCreated' && row.params.context.auxData?.isDefault) {
      const entries = worlds.get(row.sessionId) ?? new Set();
      entries.add(row.params.context.id);
      worlds.set(row.sessionId, entries);
    }
    const p = awaiting.get(row.id);
    if (p) {
      awaiting.delete(row.id);
      p(row);
    }
  }
});
async function send(method, params = {}, sessionId) {
  const id = ++serial;
  let timer;
  const reply = new Promise((r, j) => {
    awaiting.set(id, r);
    timer = setTimeout(() => j(Error('Timed out ' + method)), 4000);
  });
  child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  try {
    const row = await reply;
    if (row.error) throw Error(row.error.message);
    return row.result;
  } finally {
    clearTimeout(timer);
    awaiting.delete(id);
  }
}
async function until(fn) {
  const end = performance.now() + 16000;
  do {
    const value = await fn();
    if (value) return value;
    await delay(100);
  } while (performance.now() < end);
  throw Error('Dashboard state unavailable.');
}
try {
  await until(() => stat(join(root, 'ready')).catch(() => null));
  const sessions = new Map();
  let webview, world, workbench;
  async function walk(id, contextId) {
    const r = await send(
      'Runtime.evaluate',
      {
        contextId,
        expression: "document.getElementById('sections')?.innerText",
        returnByValue: true,
      },
      id,
    );
    if (r.result.value?.includes('draft.txt')) return id;
  }
  await until(async () => {
    const { targetInfos } = await send('Target.getTargets');
    for (const t of targetInfos.filter((t) => ['page', 'iframe'].includes(t.type))) {
      if (!sessions.has(t.targetId)) {
        sessions.set(
          t.targetId,
          (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId,
        );
        await send('Runtime.enable', {}, sessions.get(t.targetId));
        if (t.type === 'page' && t.url.includes('workbench')) workbench = sessions.get(t.targetId);
      }
      const session = sessions.get(t.targetId);
      for (const contextId of worlds.get(session) ?? [])
        if (await walk(session, contextId).catch(() => null)) {
          world = contextId;
          webview = session;
          return true;
        }
    }
    return false;
  });
  async function evaluate(expression) {
    return (
      await send('Runtime.evaluate', { contextId: world, expression, returnByValue: true }, webview)
    ).result.value;
  }
  await evaluate(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Live preview').click()",
  );
  await until(() => evaluate("document.querySelector('#body').textContent==='Draft for review'"));
  workspace.edit('draft.txt', 1, 'Revised while the preview was open');
  await until(() =>
    evaluate("document.querySelector('#body').textContent==='Revised while the preview was open'"),
  );
  if (process.env.AGENTLANE_CAPTURE_DASHBOARD) {
    const outer = workbench ?? webview;
    const bounds = (
      await send(
        'Runtime.evaluate',
        {
          expression:
            "(()=>{const el=document.querySelector('.editor-group-container.active'); if(!el)return null; const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()",
          returnByValue: true,
        },
        outer,
      )
    ).result.value;
    const { data } = await send(
      'Page.captureScreenshot',
      { format: 'png', ...(bounds ? { clip: bounds } : {}) },
      outer,
    );
    await writeFile(process.env.AGENTLANE_CAPTURE_DASHBOARD, Buffer.from(data, 'base64'));
  }
  await evaluate("document.querySelector('#emergency').click()");
  await until(() => stat(join(state, 'attention-paused')).catch(() => null));
  console.log(
    'Verified live VS Code dashboard, refreshed staged text and real emergency dispatch marker.',
  );
} finally {
  await writeFile(join(root, 'done'), '');
  const timer = setTimeout(() => child.kill('SIGTERM'), 5000);
  await done;
  clearTimeout(timer);
  await runtime.close();
  workspace.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
