import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ControlRegistry } from '../src/control-registry.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'al-vscode-selection-pressure-')));
const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireBound = process.argv.includes('--require-bound');
const paths = (suffix) =>
  ['registry', 'workspace', 'selectQueue'].map((name) => join(root, name + '-' + suffix));
const first = paths('first');
const second = paths('second');
const selections = ['registry', 'select', 'selectQueue'];
const connections = [];
let fixture;

function seed([registry, workspace, queue]) {
  connections.push(new ControlRegistry(registry, true));
  connections.push(new Workspace(workspace, [{ name: 'fixture.txt', body: 'fixture' }]));
  connections.push(new ExecutionQueue(queue, 'fixture', 'fixture', true));
}

function descriptors() {
  // Count only numeric descriptors into the fixture (skip cwd and program mappings).
  const records = execFileSync('lsof', ['-a', '-p', String(process.pid), '-F', 'fn'], {
    encoding: 'utf8',
  });
  let descriptor;
  let count = 0;
  for (const line of records.split('\n')) {
    if (line.startsWith('f')) descriptor = line.slice(1);
    if (/^\d+$/.test(descriptor) && line.startsWith('n' + root + '/')) count++;
  }
  return count;
}

async function select(paths) {
  for (const [index, command] of selections.entries()) {
    await fixture.select(command, paths[index]);
  }
}

try {
  seed(first);
  seed(second);
  fixture = await openControlFixture(root, source, { staged: true });
  await fixture.showDashboard();
  const setupDescriptors = descriptors();
  await select(first);
  const firstSelection = descriptors();
  assert(firstSelection > setupDescriptors);
  const stableRevision = fixture.models.at(-1).revision;
  const samples = [];
  for (let run = 0; run < 10; run++) {
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      await fixture.execute('refresh');
      fixture.tree.getChildren();
    }
    samples.push(performance.now() - start);
  }
  assert.equal(fixture.models.at(-1).revision, stableRevision);

  const samplesUnderChurn = [];
  try {
    for (const { db } of connections.slice(3)) db.exec('BEGIN EXCLUSIVE');
    for (let i = 0; i < 100; i++) {
      await select(second);
      const model = fixture.models.at(-1);
      for (const resource of ['Runtime registry', 'Staged workspace', 'Background queue'])
        assert(model.status.includes(resource + ' busy'));
      assert.equal(model.ownershipAvailable, false);
      if (i % 25 === 0) samplesUnderChurn.push(descriptors());
      await select(first);
    }
  } finally {
    for (const { db } of connections.slice(3)) if (db.isTransaction) db.exec('ROLLBACK');
  }
  const afterChurn = descriptors();
  assert.equal(afterChurn, firstSelection);

  for (const path of first) renameSync(path, path + '-moved');
  await fixture.execute('refresh');
  fixture.tree.getChildren();
  const afterReplacement = descriptors();
  await select(second);
  const afterExplicitReselection = descriptors();
  assert.equal(afterExplicitReselection, firstSelection);
  fixture.close();
  fixture = undefined;
  const afterDisposal = descriptors();
  assert.equal(afterDisposal, setupDescriptors);
  const sorted = [...samples].sort((a, b) => a - b);
  const report = {
    setupDescriptors,
    firstSelection,
    samplesUnderChurn,
    afterChurn,
    afterReplacement,
    afterExplicitReselection,
    afterDisposal,
    refreshTree100PairsMs: samples,
    medianMs: (sorted[4] + sorted[5]) / 2,
  };
  if (requireBound) {
    assert(Math.max(...samplesUnderChurn) <= firstSelection);
    assert.equal(afterReplacement, setupDescriptors);
  }
  console.log(JSON.stringify(report));
} finally {
  fixture?.close();
  for (const connection of connections) connection.close();
  rmSync(root, { recursive: true, force: true });
}
