import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const root = mkdtempSync(join(tmpdir(), 'al-vscode-active-resource-'));
const requireIdentity = process.argv.includes('--require-identity');
const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const queuePath = join(root, 'queue');
const spareQueuePath = join(root, 'spare-queue');
const queue = new ExecutionQueue(queuePath, 'fixture', 'fixture', true);
const spareQueue = new ExecutionQueue(spareQueuePath, 'fixture', 'fixture', true);
const jobId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const name = 'source.txt';
let body = 'fixture original';
const document = {
  uri: { scheme: 'file', fsPath: join(root, name) },
  version: 1,
  languageId: 'plaintext',
  isDirty: true,
  getText: () => body,
  positionAt: (offset) => offset,
};
const editor = {
  document,
  async edit(apply) {
    apply({
      replace(range, next) {
        assert.equal(range.start, 0);
        assert.equal(range.end, body.length);
        body = next;
        document.version++;
      },
    });
    return true;
  },
};
let fixture, workspace, spareWorkspace;

async function duringPicker(act, mutate) {
  let enterPicker, decide;
  const entered = new Promise((resolve) => (enterPicker = resolve));
  const choice = new Promise((resolve) => (decide = resolve));
  fixture.setPicker(([first]) => {
    enterPicker();
    return choice.then(() => first);
  });
  const command = act();
  assert.equal(await Promise.race([entered.then(() => true), command.then(() => false)]), true);
  mutate();
  decide();
  await command;
}

try {
  fixture = await openControlFixture(root, source, { staged: true, editor });
  const { documents, errors, execute, models, tree } = fixture;
  const model = () => models.at(-1);
  const rows = (section) => model().sections.find(({ name }) => name === section)?.rows ?? [];
  const job = () => tree.getChildren().find((item) => item.jobId === jobId);
  await fixture.select('stageBuffer', root);
  const workspacePath = join(
    root,
    readdirSync(root).find((name) => name.startsWith('agentlane-')),
  );
  const spareWorkspacePath = join(root, 'spare-workspace');
  workspace = new Workspace(workspacePath);
  workspace.edit(name, 1, 'proposal from departed workspace');
  spareWorkspace = new Workspace(spareWorkspacePath, [{ name, body }]);
  spareWorkspace.edit(name, 1, 'proposal from replacement workspace');
  await fixture.showDashboard();
  assert(rows('Staged documents').some(({ label }) => label === name));
  await duringPicker(
    () => execute('applyBuffer'),
    () => {
      renameSync(workspacePath, workspacePath + '-retired');
      renameSync(spareWorkspacePath, workspacePath);
    },
  );
  const workspaceError = errors.at(-1);
  const editorChanged = body !== 'fixture original';
  const ownershipAvailableAfterConfirmation = model().ownershipAvailable;
  await execute('refresh');
  const workspaceRetained = rows('Staged documents').some(({ label }) => label === name);
  assert.equal(editorChanged, !requireIdentity);
  assert.equal(workspaceRetained, !requireIdentity);
  if (requireIdentity) {
    assert.equal(ownershipAvailableAfterConfirmation, false);
    assert.match(workspaceError, /workspace was replaced/i);
    assert.match(model().status, /staged workspace unavailable/i);
  } else assert.equal(body, 'proposal from departed workspace');

  for (const [connection, stdout] of [
    [queue, 'result from departed queue'],
    [spareQueue, 'result from replacement queue'],
  ]) {
    connection.submit(jobId, 'printf fixture');
    connection.finish(connection.claim(), { stdout }, 'completed');
  }
  await fixture.select('selectQueue', queuePath);
  await duringPicker(
    () => execute('shellJob', job()),
    () => {
      renameSync(join(queuePath, 'queue.sqlite'), join(queuePath, 'retired.sqlite'));
      renameSync(join(spareQueuePath, 'queue.sqlite'), join(queuePath, 'queue.sqlite'));
    },
  );
  const queueError = errors.at(-1);
  const resultAfterConfirmation = documents.at(-1)?.body;
  const queueRetainedAfterConfirmation = rows('Jobs').some(({ label }) =>
    label.endsWith('aaaaaaaa'),
  );
  await execute('refresh');
  const queueRetained = Boolean(job());
  assert.equal(queueRetained, !requireIdentity);
  if (requireIdentity) {
    assert.equal(resultAfterConfirmation, undefined);
    assert(!queueRetainedAfterConfirmation);
    assert.match(queueError, /queue was replaced/i);
    assert.match(model().status, /background queue unavailable/i);
  } else assert.match(resultAfterConfirmation, /result from departed queue/);

  await fixture.select('selectQueue', queuePath);
  assert(job());
  fixture.setPicker(([first]) => first);
  await execute('shellJob', job());
  assert.match(documents.at(-1).body, /result from replacement queue/);
  const openDocumentCount = documents.length;
  fixture.setBeforeDocumentOpen(() => {
    renameSync(join(queuePath, 'queue.sqlite'), join(queuePath, 'next-retired.sqlite'));
    renameSync(join(queuePath, 'retired.sqlite'), join(queuePath, 'queue.sqlite'));
  });
  await execute('shellJob', job());
  const publishedAfterDocumentOpened = documents.length > openDocumentCount;
  assert.equal(publishedAfterDocumentOpened, !requireIdentity);
  if (requireIdentity) {
    assert.match(errors.at(-1), /queue was replaced/i);
    assert(!job());
  }
  await fixture.select('select', workspacePath);
  assert(rows('Staged documents').some(({ label }) => label === name));
  const before = body;
  await execute('applyBuffer');
  assert.equal(body, before);
  console.log(
    JSON.stringify({
      editorChanged,
      ownershipAvailableAfterConfirmation,
      workspaceRetained,
      workspaceError,
      departedQueueResultOpened: Boolean(resultAfterConfirmation),
      queueRetainedAfterConfirmation,
      queueRetained,
      queueError,
      publishedAfterDocumentOpened,
      explicitReselectionVerified: true,
    }),
  );
} finally {
  fixture?.close();
  workspace?.close();
  spareWorkspace?.close();
  queue.close();
  spareQueue.close();
  rmSync(root, { recursive: true, force: true });
}
