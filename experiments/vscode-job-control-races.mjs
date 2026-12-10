import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireObservation = process.argv.includes('--require-observation');
const root = mkdtempSync(join(tmpdir(), 'al-vscode-job-controls-'));
const workspacePath = join(root, 'workspace');
const queuePath = join(root, 'queue');
const workspace = new Workspace(workspacePath, [
  { name: 'note', body: 'original' },
  { name: 'another', body: 'original' },
]);
const jobs = new WorkspaceJobs(workspace);
const queue = new ExecutionQueue(queuePath, 'fixture', 'fixture', true);
const queueId = (sequence) => String(sequence).padStart(8, '0') + '-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
let host;

async function race(id, action, mutate, { queueJob = false, fromDashboard = false } = {}) {
  let picks = 0;
  host.setPicker((choices) => {
    picks++;
    if (action === 'priority' && picks === 1) {
      assert(choices.includes('priority'));
      return 'priority';
    }
    const selected = action === 'priority' ? '4' : action;
    assert(choices.includes(selected));
    mutate();
    return selected;
  });
  const errorCount = host.errors.length;
  if (fromDashboard) {
    const { revision, sections } = host.models.at(-1);
    const row = sections.find(({ name }) => name === 'Jobs').rows.find(({ label }) => label === id);
    assert(row?.token);
    await host.send({ type: 'act', revision, key: row.token });
  } else {
    const item = host.tree.getChildren().find(({ jobId }) => jobId === id);
    assert(item);
    await host.execute(queueJob ? 'shellJob' : 'control', item);
  }
  assert.equal(picks, action === 'priority' ? 2 : 1);
  return host.errors.slice(errorCount);
}

function expectRefusal(errors) {
  if (requireObservation) assert.match(errors[0], /job changed while/i);
  else assert.deepEqual(errors, []);
}

try {
  host = await openControlFixture(root, source, { staged: true });
  await host.select('select', workspacePath);
  await host.select('selectQueue', queuePath);
  await host.showDashboard();

  jobs.submit('review', [{ name: 'note', version: 1, body: 'proposal', review: true }]);
  await host.execute('refresh');
  const reviewErrors = await race('review', 'pause', () => assert(jobs.tick()), {
    fromDashboard: true,
  });
  const stagedStateAfterPause = jobs.get('review').state;
  assert.equal(stagedStateAfterPause, requireObservation ? 'waiting_for_approval' : 'suspended');
  expectRefusal(reviewErrors);
  const reviewVisible = host.models
    .at(-1)
    .sections.find(({ name }) => name === 'Jobs')
    .rows.some(
      ({ label, detail }) => label === 'review' && detail.startsWith('waiting_for_approval'),
    );
  assert.equal(reviewVisible, requireObservation);
  assert.equal(workspace.read('note').body, 'original');
  if (!requireObservation) {
    jobs.control('review', 'resume');
    assert(jobs.tick());
  }
  host.setPicker((choices) => (choices.includes('review') ? 'review' : 'Decline this staged edit'));
  await host.execute(
    'control',
    host.tree.getChildren().find(({ jobId }) => jobId === 'review'),
  );
  assert.equal(jobs.get('review').state, 'cancelled');

  jobs.submit('progress', [
    { name: 'note', version: 1, body: 'first step' },
    { name: 'another', version: 1, body: 'second step' },
    { name: 'note', version: 2, body: 'third step' },
  ]);
  assert(jobs.tick());
  const progressErrors = await race('progress', 'pause', () => assert(jobs.tick()));
  const stagedStateAfterProgress = jobs.get('progress').state;
  assert.equal(stagedStateAfterProgress, requireObservation ? 'running' : 'suspended');
  assert.equal(jobs.get('progress').progress, 2);
  assert.equal(workspace.read('another').body, 'second step');
  expectRefusal(progressErrors);
  jobs.control('progress', 'cancel');

  queue.submit(queueId(1), 'printf fixture');
  const stateErrors = await race(queueId(1), 'priority', () => queue.control(queueId(1), 'pause'), {
    queueJob: true,
  });
  const priorityAfterStateChange = queue.status(queueId(1)).priority;
  assert.equal(queue.status(queueId(1)).state, 'suspended');
  assert.equal(priorityAfterStateChange, requireObservation ? 0 : 4);
  expectRefusal(stateErrors);

  const priorityErrors = await race(
    queueId(1),
    'priority',
    () => queue.control(queueId(1), 'priority', 3),
    {
      queueJob: true,
    },
  );
  const priorityAfterSecondOperator = queue.status(queueId(1)).priority;
  assert.equal(priorityAfterSecondOperator, requireObservation ? 3 : 4);
  expectRefusal(priorityErrors);
  assert.deepEqual(await race(queueId(1), 'priority', () => {}, { queueJob: true }), []);
  assert.equal(queue.status(queueId(1)).priority, 4);

  queue.submit(queueId(2), 'printf fixture');
  const stopErrors = await race(
    queueId(2),
    'cancel',
    () => assert.equal(queue.claim().id, queueId(2)),
    {
      queueJob: true,
    },
  );
  assert.deepEqual(stopErrors, []);
  assert.equal(queue.status(queueId(2)).state, 'cancelling');
  console.log(
    JSON.stringify({
      stagedStateAfterPause,
      reviewVisibleImmediately: reviewVisible,
      stagedStateAfterProgress,
      priorityAfterStateChange,
      priorityAfterSecondOperator,
      freshReviewVerified: true,
      freshPriorityVerified: true,
      cancellationAfterClaimVerified: true,
    }),
  );
} finally {
  host?.close();
  queue.close();
  workspace.close();
  rmSync(root, { recursive: true, force: true });
}
