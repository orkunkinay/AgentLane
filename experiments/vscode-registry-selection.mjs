import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ControlRegistry } from '../src/control-registry.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireIdentity = process.argv.includes('--require-identity');
const root = mkdtempSync(join(tmpdir(), 'al-vscode-registry-selection-'));
const path = join(root, 'selected');
const precedingPath = join(root, 'preceding');
const replacementPath = join(root, 'replacement');
const preceding = new ControlRegistry(precedingPath, true);
const intended = new ControlRegistry(path, true);
const replacement = new ControlRegistry(replacementPath, true);
const owner = 'test-connection';
let fixture, locked;

function token(model) {
  return model.sections.find(({ name }) => name === 'Human assistance')?.rows[0]?.token;
}

try {
  for (const registry of [preceding, intended, replacement]) {
    registry.start(['workspace'], owner);
    registry.requestHandoff(owner, 'workspace', 'review', 'manual_review');
  }
  fixture = await openControlFixture(root, source, { staged: true });
  const { errors, execute, models, send, tree } = fixture;
  const model = () => models.at(-1);
  const assistance = () => tree.getChildren().find(({ request }) => request?.request === 'review');
  await fixture.select('registry', precedingPath);
  await fixture.showDashboard();
  const oldItem = assistance();
  const stale = { type: 'act', revision: model().revision, key: token(model()) };
  assert(oldItem && stale.key);

  intended.db.exec('BEGIN EXCLUSIVE');
  locked = true;
  await fixture.select('registry', path);
  assert.match(model().status, /registry busy/i);
  const firstPending = model().revision;
  assert(!assistance());
  await send(stale);
  await execute('handoff', oldItem);
  assert.match(errors.at(-1), /current assistance request/i);
  assert.equal(preceding.handoffStatus(owner, 'review').state, 'waiting');

  intended.db.exec('ROLLBACK');
  locked = false;
  assert(assistance());
  await send({ ...stale, revision: firstPending });
  assert.equal(intended.handoffStatus(owner, 'review').state, 'waiting');
  assert.equal(model().revision, firstPending);
  await execute('refresh');
  assert(assistance() && token(model()));
  await send({ type: 'act', revision: model().revision, key: token(model()) });
  assert.equal(intended.handoffStatus(owner, 'review').state, 'human_control');

  await fixture.select('registry', precedingPath);
  intended.db.exec('BEGIN EXCLUSIVE');
  locked = true;
  await fixture.select('registry', path);
  const pendingRevision = model().revision;
  assert.match(model().status, /registry busy/i);
  intended.db.exec('ROLLBACK');
  locked = false;
  renameSync(join(path, 'control.sqlite'), join(path, 'retired.sqlite'));
  renameSync(join(replacementPath, 'control.sqlite'), join(path, 'control.sqlite'));

  // The tree is another read path and may run before the dashboard republishes.
  const attachedFromTree = Boolean(assistance());
  await execute('refresh');
  const attachedFromDashboard = Boolean(token(model()));
  const remainsUnavailable = /registry unavailable/i.test(model().status);
  assert(model().revision > pendingRevision);
  if (requireIdentity) {
    assert(!attachedFromTree && !attachedFromDashboard && remainsUnavailable);
  } else {
    assert(attachedFromTree && attachedFromDashboard && !remainsUnavailable);
  }

  await fixture.select('registry', path);
  assert(assistance() && token(model()));
  const selected = new ControlRegistry(path);
  try {
    assert.equal(selected.handoffStatus(owner, 'review').state, 'waiting');
    await send({ type: 'act', revision: model().revision, key: token(model()) });
    assert.equal(selected.handoffStatus(owner, 'review').state, 'human_control');
  } finally {
    selected.close();
  }
  console.log(
    JSON.stringify({
      unchangedDatabaseRecovered: true,
      previousActionsRefused: true,
      attachedFromTree,
      attachedFromDashboard,
      remainsUnavailable,
      freshExplicitSelectionWorks: true,
    }),
  );
} finally {
  if (locked) intended.db.exec('ROLLBACK');
  fixture?.close();
  preceding.close();
  intended.close();
  replacement.close();
  rmSync(root, { recursive: true, force: true });
}
