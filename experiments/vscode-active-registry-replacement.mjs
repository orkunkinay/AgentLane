import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ControlRegistry } from '../src/control-registry.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const root = mkdtempSync(join(tmpdir(), 'al-vscode-active-registry-'));
const path = join(root, 'active');
const retired = join(root, 'retired');
const spare = join(root, 'spare');
const original = new ControlRegistry(path, true);
const replacement = new ControlRegistry(spare, true);
const owner = 'fixture-connection';
const requireIdentity = process.argv.includes('--require-identity');
let fixture;

try {
  for (const registry of [original, replacement]) registry.start(['workspace'], owner);
  fixture = await openControlFixture(root, resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.'), {
    staged: true,
  });
  const { errors, execute, models, tree } = fixture;
  await fixture.select('registry', path);
  await fixture.showDashboard();
  const model = () => models.at(-1);
  const dashboardHasConnection = () =>
    model().sections.some(({ name, rows }) => name === 'Connections' && rows.length > 0);
  const connection = () => tree.getChildren().find(({ agentId }) => agentId === owner);
  const item = connection();
  assert(item);
  let enterPicker, decide;
  const entered = new Promise((resolve) => (enterPicker = resolve));
  const choice = new Promise((resolve) => (decide = resolve));
  fixture.setPicker(() => {
    enterPicker();
    return choice;
  });
  const command = execute('agent', item);
  await entered;
  renameSync(path, retired);
  renameSync(spare, path);
  decide('Cancel connection');
  await command;
  const dashboardRetainedBeforeRefresh = dashboardHasConnection();
  await execute('refresh');
  const report = {
    selectedControl: original.controlState(owner),
    replacementControl: replacement.controlState(owner),
    wakeupWrittenToReplacement: existsSync(join(path, 'cancel-wakeup')),
    treeRetainedConnection: Boolean(connection()),
    dashboardRetainedBeforeRefresh,
    dashboardRetainedConnection: dashboardHasConnection(),
    operatorError: errors.at(-1),
  };
  assert.equal(report.selectedControl, 'enabled');
  assert.equal(report.replacementControl, 'enabled');
  assert(!report.wakeupWrittenToReplacement);
  if (requireIdentity) {
    assert(!report.treeRetainedConnection);
    assert(!report.dashboardRetainedBeforeRefresh);
    assert(!report.dashboardRetainedConnection);
    assert.match(report.operatorError, /was replaced\. Select it again/);
    assert.match(model().status, /registry unavailable/i);
  } else {
    assert(report.treeRetainedConnection);
    assert(report.dashboardRetainedBeforeRefresh);
    assert(report.dashboardRetainedConnection);
    assert.match(report.operatorError, /readonly database/i);
  }

  renameSync(path, spare);
  renameSync(retired, path);
  await execute('refresh');
  if (requireIdentity) assert(!connection());
  await fixture.select('registry', path);
  assert(connection());
  fixture.setPicker(() => 'Cancel connection');
  await execute('agent', connection());
  assert.equal(original.controlState(owner), 'cancelled');
  assert(existsSync(join(path, 'cancel-wakeup')));
  assert.equal(replacement.controlState(owner), 'enabled');
  report.freshExplicitCancellationWorks = true;
  console.log(JSON.stringify(report));
} finally {
  fixture?.close();
  original.close();
  replacement.close();
  rmSync(root, { recursive: true, force: true });
}
