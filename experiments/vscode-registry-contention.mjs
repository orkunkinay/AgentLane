import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireResponsive = process.argv.includes('--require-responsive');
const staged = process.argv.includes('--staged');
const root = mkdtempSync(join(tmpdir(), 'al-vscode-registry-'));
const workspacePath = join(root, 'workspace');
const workspace = new Workspace(workspacePath, [{ name: 'note', body: 'original' }]);
const directory = join(root, 'control');
const registry = new ControlRegistry(directory, true);
let fixture, locked;

async function measure(act) {
  const start = performance.now();
  const timer = delay(0).then(() => performance.now() - start);
  const result = await Promise.resolve()
    .then(act)
    .catch((error) => ({ error }));
  return { result, hostTimerMs: await timer };
}

try {
  const owner = registry.start(['workspace']);
  registry.requestHandoff(owner, 'workspace', 'review', 'manual_review');
  fixture = await openControlFixture(root, source, { staged });
  const { errors, execute, models, tree } = fixture;
  await fixture.select('select', workspacePath);
  assert(tree.getChildren().some(({ name }) => name === 'note'));
  await fixture.select('registry', directory);
  await fixture.showDashboard();
  assert.deepEqual(errors, []);
  const item = tree.getChildren().find(({ request }) => request?.request === 'review');
  assert(item);
  assert(models.at(-1).sections.find(({ name }) => name === 'Human assistance').rows.length === 1);

  registry.db.exec('BEGIN EXCLUSIVE');
  locked = true;
  const dashboardRefresh = await measure(() => execute('refresh'));
  const blockedModel = models.at(-1);
  const treeRefresh = await measure(() => tree.getChildren());
  const independentDocumentsVisible = blockedModel.sections.some(
    ({ name }) => name === 'Staged documents',
  );
  if (requireResponsive) {
    assert.match(blockedModel.status, /registry busy/i);
    assert(independentDocumentsVisible);
    assert(treeRefresh.result.some(({ label }) => /registry busy/i.test(label)));
    assert(treeRefresh.result.some(({ name }) => name === 'note'));
  } else {
    assert.equal(blockedModel.status, 'Runtime data unavailable');
    assert(!independentDocumentsVisible);
    assert.match(treeRefresh.result.error.message, /database is locked/i);
  }
  registry.db.exec('ROLLBACK');
  locked = false;
  await execute('refresh');
  assert(models.at(-1).sections.find(({ name }) => name === 'Human assistance').rows.length === 1);

  registry.db.exec('BEGIN IMMEDIATE');
  locked = true;
  const decision = await measure(() => execute('handoff', item));
  assert.match(errors.at(-1), requireResponsive ? /registry is busy/i : /database is locked/i);
  assert.equal(registry.handoffStatus(owner, 'review').state, 'waiting');
  registry.db.exec('ROLLBACK');
  locked = false;
  registry.decideHandoff(owner, 'review', 'take');
  registry.decideHandoff(owner, 'review', 'handback');
  await execute('handoff', item);
  assert.match(errors.at(-1), /state changed/i);
  assert.equal(registry.handoffStatus(owner, 'review').state, 'returned');
  registry.requestHandoff(owner, 'workspace', 'fresh', 'manual_review');
  await execute(
    'handoff',
    tree.getChildren().find(({ request }) => request?.request === 'fresh'),
  );
  assert.equal(registry.handoffStatus(owner, 'fresh').state, 'human_control');
  let selectionTimerMs;
  if (requireResponsive) {
    registry.db.exec('BEGIN EXCLUSIVE');
    locked = true;
    const selection = await measure(() => fixture.select('registry', directory));
    assert.ifError(selection.result?.error);
    assert.match(models.at(-1).status, /registry busy/i);
    registry.db.exec('ROLLBACK');
    locked = false;
    await execute('refresh');
    assert(tree.getChildren().some(({ request }) => request?.request === 'fresh'));
    await execute('handoff', item);
    assert.match(errors.at(-1), /current assistance request/i);
    selectionTimerMs = selection.hostTimerMs;
    assert(selectionTimerMs < 500);
  }
  const times = [dashboardRefresh.hostTimerMs, treeRefresh.hostTimerMs, decision.hostTimerMs];
  if (requireResponsive) assert(times.every((ms) => ms < 500));
  else assert(times.every((ms) => ms > 750));
  console.log(
    JSON.stringify({
      staged,
      dashboardTimerMs: times[0],
      treeTimerMs: times[1],
      decisionTimerMs: times[2],
      selectionTimerMs,
      independentDocumentsVisible,
      staleDecisionRefused: true,
      freshDecisionAccepted: true,
    }),
  );
} finally {
  if (locked) registry.db.exec('ROLLBACK');
  fixture?.close();
  registry.close();
  workspace.close();
  rmSync(root, { recursive: true, force: true });
}
