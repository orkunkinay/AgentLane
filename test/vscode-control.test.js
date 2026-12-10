import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { ExecutionQueue } from '../src/execution-queue.js';

test('dashboard actions stay bound to their rendered resources', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-dashboard-bindings.mjs', '--require-binding'],
    {
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(JSON.parse(output).cases.length, 5);
});

test('busy resource selections invalidate old controls and recover only the selected identity', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-resource-selection.mjs', '--require-recovery'],
    {
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(JSON.parse(output).resources.length, 2);
});

test('pending registry selection requires a fresh choice after database replacement', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-registry-selection.mjs', '--require-identity'],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(JSON.parse(output).freshExplicitSelectionWorks, true);
});

test('moving an active registry during confirmation retires the displayed connection', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-active-registry-replacement.mjs', '--require-identity'],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(JSON.parse(output).freshExplicitCancellationWorks, true);
});

test('moving active workspace and queue files revokes pending editor and result actions', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-active-resource-replacement.mjs', '--require-identity'],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(JSON.parse(output).explicitReselectionVerified, true);
});

test('full job histories keep older pending decisions visible and advance after a decision', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-job-attention.mjs', '--require-attention'],
    { encoding: 'utf8', timeout: 15000 },
  );
  const report = JSON.parse(output);
  assert.equal(report.nextReviewAdvanced, true);
  assert.equal(report.nextPausedJobAdvanced, true);
});

test('job decisions preserve worker progress and competing operator changes', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-job-control-races.mjs', '--require-observation'],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(JSON.parse(output).cancellationAfterClaimVerified, true);
});

test('runtime control confirmations respect newer operator decisions across legacy writers', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-connection-control-races.mjs', '--require-observation'],
    { encoding: 'utf8', timeout: 10000 },
  );
  const report = JSON.parse(output);
  assert.equal(report.dispatchRefused, true);
  assert.equal(report.resumeSurvivedHeartbeat, true);
  assert.equal(report.expiredIdentityRejected, true);
});

test('a stale global Resume preserves a later cross-process emergency pause', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-emergency-resume-race.mjs', '--require-observation'],
    { encoding: 'utf8', timeout: 10000 },
  );
  const report = JSON.parse(output);
  assert.equal(report.roundTrip.dispatchBlocked, true);
  assert.equal(report.repeatedPause.dispatchBlocked, true);
  assert.equal(report.enabledPickerCount, 0);
});

test('the staged Control Center isolates workspace and queue lock contention', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/vscode-resource-contention.mjs', '--require-responsive'],
    {
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(JSON.parse(output).decisionsAfterUnlockVerified, true);
});

test('Control Center pickers respect concurrent workspace and queue changes', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-review-ui-'));
  const directory = join(root, 'workspace');
  const scenarios = ['stale', 'changed-in-preview', 'changed-in-picker', 'current'];
  const workspace = new Workspace(
    directory,
    scenarios.map((name) => ({ name, body: 'original' })),
  );
  const jobs = new WorkspaceJobs(workspace);
  const queue = new ExecutionQueue(join(root, 'queue'), 'fixture', 'fixture', true);
  const replacementQueue = new ExecutionQueue(
    join(root, 'replacement'),
    'fixture',
    'fixture',
    true,
  );
  const jobId = randomUUID();
  queue.submit(jobId, 'fixture');
  for (const name of scenarios) {
    jobs.submit(name, [{ name, version: 1, body: 'proposal', review: true }]);
    assert.equal(jobs.tick(), true);
  }
  workspace.edit('stale', 1, 'changed');

  const extensionPath = join(root, 'extension');
  execFileSync(process.execPath, ['scripts/stage-vscode.mjs', extensionPath]);
  const mockPath = join(extensionPath, 'node_modules/vscode');
  mkdirSync(mockPath, { recursive: true });
  writeFileSync(join(mockPath, 'index.js'), '');
  const require = createRequire(join(extensionPath, 'extension.cjs'));
  const commands = new Map();
  const disposable = { dispose() {} };
  let tree,
    scenario,
    provider,
    selectedPath = directory;
  const actions = [];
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
    Uri: { from: ({ path }) => path },
    workspace: {
      registerTextDocumentContentProvider(_scheme, registered) {
        provider = registered;
        return disposable;
      },
      onDidCloseTextDocument: () => disposable,
      openTextDocument: async (uri) => provider.provideTextDocumentContent(uri),
    },
    commands: {
      registerCommand(name, run) {
        commands.set(name, run);
        return disposable;
      },
      async executeCommand(name) {
        assert.equal(name, 'vscode.diff');
        actions.push('preview');
        if (scenario === 'changed-in-preview') workspace.edit(scenario, 1, 'changed');
      },
    },
    window: {
      createTreeView(_, options) {
        tree = options.treeDataProvider;
        return { ...disposable, visible: false };
      },
      showOpenDialog: async () => [{ fsPath: selectedPath }],
      async showQuickPick(choices) {
        if (choices.includes('review')) return 'review';
        if (choices.includes('Inspect result')) {
          if (scenario === 'job-completed')
            queue.finish(queue.claim(), { stdout: 'completed output' }, 'completed');
          if (scenario === 'queue-changed') {
            selectedPath = replacementQueue.directory;
            await commands.get('agentlane.selectQueue')();
          }
          return 'Inspect result';
        }
        if (choices.includes('Return control to agent')) {
          if (scenario === 'new-takeover') {
            workspace.hold(false);
            workspace.hold(true);
          }
          return 'Return control to agent';
        }
        assert.ok(choices.includes('Approve this staged edit'));
        actions.push('approval');
        if (scenario === 'changed-in-picker') workspace.edit(scenario, 1, 'changed');
        return 'Approve this staged edit';
      },
      async showWarningMessage(message) {
        actions.push(['warning', message]);
      },
      async showErrorMessage(message) {
        actions.push(['error', message]);
      },
      async showTextDocument(contents) {
        actions.push(['result', JSON.parse(contents)]);
      },
    },
  };
  const modulePath = require.resolve('vscode');
  require('vscode');
  require.cache[modulePath].exports = vscode;
  const context = { extensionPath, subscriptions: [] };
  t.after(() => {
    for (const item of context.subscriptions) item.dispose();
    delete require.cache[modulePath];
    workspace.close();
    replacementQueue.close();
    queue.close();
    rmSync(root, { recursive: true, force: true });
  });
  await require('./extension.cjs').activate(context);
  await commands.get('agentlane.select')();
  const observed = [];
  for (scenario of scenarios) {
    actions.length = 0;
    const item = tree.getChildren().find((row) => row.jobId === scenario);
    assert.ok(item);
    await commands.get('agentlane.control')(item);
    observed.push(actions.map((action) => (Array.isArray(action) ? action[0] : action)));
    assert.equal(
      jobs.get(scenario).state,
      scenario === 'current' ? 'queued' : 'waiting_for_approval',
    );
  }
  assert.deepEqual(observed, [
    ['warning'],
    ['preview', 'warning'],
    ['preview', 'approval', 'error'],
    ['preview', 'approval'],
  ]);
  assert.equal(jobs.tick(), true);
  assert.deepEqual({ ...workspace.read('current') }, { body: 'proposal', version: 2 });
  for (const name of scenarios.slice(0, -1)) assert.equal(workspace.read(name).body, 'changed');

  workspace.hold(true);
  const before = workspace.ownershipEpoch();
  scenario = 'new-takeover';
  actions.length = 0;
  await commands.get('agentlane.ownership')();
  assert.equal(workspace.isHeld(), true);
  assert.equal(workspace.ownershipEpoch(), before + 2);
  assert.match(actions[0][1], /Workspace ownership changed/);

  scenario = 'same-takeover';
  actions.length = 0;
  await commands.get('agentlane.ownership')();
  assert.equal(workspace.isHeld(), false);
  assert.equal(workspace.ownershipEpoch(), before + 3);
  assert.deepEqual(actions, []);

  selectedPath = queue.directory;
  await commands.get('agentlane.selectQueue')();
  const shellJob = tree.getChildren().find((row) => row.jobId === jobId);
  scenario = 'job-completed';
  await commands.get('agentlane.shellJob')(shellJob);
  const completedResult = [...actions];

  actions.length = 0;
  scenario = 'queue-changed';
  await commands.get('agentlane.shellJob')(shellJob);
  assert.deepEqual(
    { completed: completedResult, afterSwitch: actions },
    {
      completed: [
        ['result', { id: jobId, state: 'completed', result: { stdout: 'completed output' } }],
      ],
      afterSwitch: [['error', 'Queue selection changed.']],
    },
  );
});
