import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlRegistry } from '../src/control-registry.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireRecovery = process.argv.includes('--require-recovery');
const autoRefresh = process.argv.includes('--auto-refresh');
assert(!autoRefresh || requireRecovery);
const root = mkdtempSync(join(tmpdir(), 'al-vscode-selection-'));
const registry = new ControlRegistry(join(root, 'control'), true);
const opened = [];
const held = new Set();
let host;

function resource(kind, number, directory = join(root, `${kind}-${number}`)) {
  let connection, jobId, status;
  if (kind === 'workspace') {
    const name = `doc-${number}`;
    connection = new Workspace(directory, [{ name, body: 'fixture' }]);
    const jobs = new WorkspaceJobs(connection);
    jobId = `job-${number}`;
    jobs.submit(jobId, [{ name, version: 1, body: 'proposed' }]);
    status = () => jobs.get(jobId).state;
  } else {
    connection = new ExecutionQueue(directory, 'fixture', 'fixture', true);
    jobId = `${String(number).padStart(8, '0')}-aaaa-4aaa-aaaa-aaaaaaaaaaaa`;
    connection.submit(jobId, 'printf fixture');
    status = () => connection.status(jobId).state;
  }
  opened.push(connection);
  return { directory, jobId, status, db: connection.db, connection };
}

function lock(resource) {
  resource.db.exec('BEGIN EXCLUSIVE');
  held.add(resource.db);
}

function unlock(resource) {
  resource.db.exec('ROLLBACK');
  held.delete(resource.db);
}

function job(resource) {
  return host.tree.getChildren().find(({ jobId }) => jobId === resource.jobId);
}

async function exercise(kind, firstNumber) {
  const command = kind === 'workspace' ? 'select' : 'selectQueue';
  const action = kind === 'workspace' ? 'control' : 'shellJob';
  const label = kind === 'workspace' ? 'Staged workspace' : 'Background queue';
  const original = resource(kind, firstNumber);
  const target = resource(kind, firstNumber + 1);
  const latest = resource(kind, firstNumber + 2);
  const replaced = resource(kind, firstNumber + 3);
  await host.select(command, original.directory);
  const oldAction = job(original);
  assert(oldAction);
  const oldModel = host.models.at(-1);
  const oldToken = oldModel.sections
    .find(({ name }) => name === 'Jobs')
    .rows.find(
      ({ label }) => label === original.jobId || label.endsWith(original.jobId.slice(0, 8)),
    ).token;

  lock(target);
  const oldErrors = host.errors.length;
  await host.select(command, target.directory);
  const pendingStatus = host.models.at(-1).status.includes(label + ' busy');
  assert.equal(pendingStatus, requireRecovery);
  assert.equal(host.errors.length - oldErrors, requireRecovery ? 0 : 1);
  assert(
    host.models
      .at(-1)
      .sections.some(({ name, rows }) => name === 'Human assistance' && rows.length === 1),
  );
  assert.equal(Boolean(job(original)), !requireRecovery);
  await host.send({ type: 'act', revision: oldModel.revision, key: oldToken });
  const oldActionChangedPreviousSelection = original.status() === 'cancelled';
  assert.equal(oldActionChangedPreviousSelection, !requireRecovery);
  await host.execute(action, oldAction);
  assert.equal(original.status(), requireRecovery ? 'queued' : 'cancelled');
  const pendingModel = host.models.at(-1);
  unlock(target);
  if (requireRecovery && kind === 'workspace') {
    assert.equal(pendingModel.ownershipAvailable, false);
    assert(job(target));
    await host.send({ type: 'act', revision: pendingModel.revision, key: 'ownership' });
    assert.equal(target.connection.isHeld(), false);
  }
  let autoRecoveryMs;
  if (autoRefresh && kind === 'queue') {
    const released = performance.now();
    const prefix = target.jobId.slice(0, 8);
    const published = () =>
      host.models
        .at(-1)
        .sections.some(({ rows }) => rows.some(({ label }) => label.endsWith(prefix)));
    while (!published() && performance.now() - released < 4500) await delay(10);
    assert(published(), 'The dashboard did not recover on its scheduled refresh.');
    autoRecoveryMs = performance.now() - released;
  } else await host.execute('refresh');
  const recoveredWithoutPicker = Boolean(job(target));
  assert.equal(recoveredWithoutPicker, requireRecovery);
  if (requireRecovery) {
    await host.execute(action, job(target));
    assert.equal(target.status(), 'cancelled');
  }

  lock(target);
  await host.select(command, target.directory);
  await host.select(command, latest.directory);
  assert(job(latest));
  unlock(target);
  await host.execute('refresh');
  assert(job(latest) && !job(target));

  lock(replaced);
  await host.select(command, replaced.directory);
  let replacement;
  if (kind === 'workspace') {
    renameSync(replaced.directory, replaced.directory + '-original');
    replacement = resource(kind, firstNumber + 4, replaced.directory);
  } else {
    const database = join(replaced.directory, 'queue.sqlite');
    renameSync(database, database + '-original');
    const next = resource(kind, firstNumber + 4);
    renameSync(join(next.directory, 'queue.sqlite'), database);
    replacement = { ...next, directory: replaced.directory };
  }
  unlock(replaced);
  await host.execute('refresh');
  assert(!job(replacement));
  if (requireRecovery) {
    assert(host.models.at(-1).status.includes(label + ' unavailable'));
    assert(!job(latest));
  }
  await host.select(command, replacement.directory);
  assert(job(replacement));
  return {
    kind,
    pendingStatus,
    oldActionChangedPreviousSelection,
    recoveredWithoutPicker,
    autoRecoveryMs,
    latestSelectionPreserved: true,
    replacementKind: kind === 'workspace' ? 'directory' : 'database',
    replacementRequiredExplicitSelection: true,
  };
}

try {
  const agent = registry.start(['workspace']);
  registry.requestHandoff(agent, 'workspace', 'assist', 'manual_review');
  host = await openControlFixture(root, source, { staged: true });
  host.setPicker((choices) => (choices.includes('cancel') ? 'cancel' : choices[0]));
  await host.select('registry', join(root, 'control'));
  await host.showDashboard();
  console.log(
    JSON.stringify({ resources: [await exercise('workspace', 1), await exercise('queue', 6)] }),
  );
} finally {
  for (const db of held) db.exec('ROLLBACK');
  host?.close();
  for (const connection of opened) connection.close();
  registry.close();
  rmSync(root, { recursive: true, force: true });
}
