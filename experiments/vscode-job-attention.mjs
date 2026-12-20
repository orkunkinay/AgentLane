import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireAttention = process.argv.includes('--require-attention');
const measure = process.argv.includes('--measure');
const render = process.argv.includes('--render');
assert(!render || requireAttention);
const root = mkdtempSync(join(tmpdir(), 'al-vscode-job-attention-'));
const workspacePath = join(root, 'workspace');
const queuePath = join(root, 'queue');
const workspace = new Workspace(workspacePath, [{ name: 'note', body: 'original' }]);
const jobs = new WorkspaceJobs(workspace);
const queue = new ExecutionQueue(queuePath, 'fixture', 'fixture', true);
const reviewId = (index) => 'review-' + index;
const queueId = (index) => String(index + 1).padStart(8, '0') + '-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const longWait = 36;
const historySize = 512;
let host;

function seed() {
  for (let i = 0; i < longWait; i++) {
    jobs.submit(reviewId(i), [{ name: 'note', version: 1, body: 'proposed', review: true }]);
    assert(jobs.tick());
    queue.submit(queueId(i), 'printf fixture');
    queue.control(queueId(i), 'pause');
  }
  queue.submit(queueId(longWait), 'printf fixture');
  assert.equal(queue.claim().id, queueId(longWait));
  queue.recover();
  queue.submit(queueId(longWait + 1), 'printf fixture');
  assert.equal(queue.claim().id, queueId(longWait + 1));
  const completed = [];
  for (let i = longWait; i < historySize; i++) {
    const id = 'resolved-' + i;
    jobs.submit(id, [{ name: 'note', version: 1, body: 'fixture' }]);
    jobs.control(id, 'cancel');
    if (i > longWait + 1) completed.push({ id: queueId(i), script: 'printf fixture' });
  }
  // Only the final history is shown to the operator. Use the queue's batch
  // API to avoid three separate disk commits per completed fixture job.
  queue.submitBatch(completed);
  queue.transaction(() => {
    for (const { id } of completed) {
      const job = queue.claim();
      assert.equal(job.id, id);
      queue.finish(job, { stdout: 'fixture' }, 'completed');
    }
  });
  assert.equal(jobs.list().length, historySize);
  const rows = queue.list();
  assert.equal(rows.length, historySize);
  assert.equal(rows.filter(({ state }) => state === 'completed').length, completed.length);
}

async function verifyRender(initial, advanced, token, summary) {
  const { chromium } = await import('playwright');
  const path = join(root, 'dashboard.html');
  writeFileSync(
    path,
    readFileSync(join(source, 'integrations/vscode/dashboard.html'), 'utf8').replaceAll(
      '{NONCE}',
      'fixture',
    ),
  );
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    for (const width of [1100, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.addInitScript(() => {
        window.acquireVsCodeApi = () => ({ postMessage() {} });
      });
      await page.goto(pathToFileURL(path).href);
      await page.evaluate((model) => window.postMessage(model, '*'), initial);
      await page.getByText(summary, { exact: true }).waitFor();
      const button = page.locator('button[data-key="' + token + '"]');
      await button.focus();
      await page.evaluate((model) => window.postMessage(model, '*'), advanced);
      await page.getByText(reviewId(32), { exact: true }).waitFor();
      assert(await button.evaluate((node) => node === document.activeElement));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

try {
  seed();
  host = await openControlFixture(root, source, { staged: true });
  await host.select('select', workspacePath);
  await host.select('selectQueue', queuePath);
  await host.showDashboard();
  const model = () => host.models.at(-1);
  const section = () => model().sections.find(({ name }) => name === 'Jobs');
  const shown = (id) => section().rows.find(({ label }) => label === id);
  const shownQueue = (id) => section().rows.find(({ label }) => label.endsWith(id.slice(0, 8)));
  const tree = host.tree.getChildren();
  const stagedTree = tree.filter(({ contextValue }) => contextValue === 'job');
  const queueTree = tree.filter(({ contextValue }) => contextValue === 'shellJob');
  assert.equal(stagedTree.length, historySize);
  assert.equal(queueTree.length, historySize);
  const report = {
    dashboardRows: section().rows.length,
    dashboardReviews: section().rows.filter(({ detail }) =>
      detail.startsWith('waiting_for_approval'),
    ).length,
    dashboardPausedQueue: section().rows.filter(({ detail }) => detail === 'suspended').length,
    runningQueueJobShown: Boolean(shownQueue(queueId(longWait + 1))),
    uncertainQueueJobShown: Boolean(shownQueue(queueId(longWait))),
    oldestReviewShown: Boolean(shown(reviewId(0))),
    oldestPausedJobShown: Boolean(shownQueue(queueId(0))),
    summary: section().summary,
    firstWorkspaceTreeJob: stagedTree[0].jobId,
    firstQueueTreeJob: queueTree[0].jobId,
    treeJobs: stagedTree.length + queueTree.length,
  };
  assert.equal(report.dashboardRows, 64);
  if (measure) {
    report.dashboardRefresh25Ms = [];
    report.treeRead25Ms = [];
    const revision = model().revision;
    for (let run = 0; run < 5; run++) {
      let start = performance.now();
      for (let i = 0; i < 25; i++) await host.execute('refresh');
      report.dashboardRefresh25Ms.push(performance.now() - start);
      start = performance.now();
      for (let i = 0; i < 25; i++) host.tree.getChildren();
      report.treeRead25Ms.push(performance.now() - start);
    }
    assert.equal(model().revision, revision);
  }
  if (requireAttention) {
    assert.equal(report.dashboardReviews, 32);
    assert.equal(report.dashboardPausedQueue, 30);
    assert(report.runningQueueJobShown && report.uncertainQueueJobShown);
    assert(report.oldestReviewShown && report.oldestPausedJobShown);
    assert.equal(report.firstWorkspaceTreeJob, reviewId(0));
    assert.equal(report.firstQueueTreeJob, queueId(longWait + 1));
    assert(
      tree.findIndex(({ jobId }) => jobId === reviewId(35)) <
        tree.findIndex(({ jobId }) => jobId === queueId(historySize - 1)),
    );
    assert.match(report.summary, /480 more staged jobs and 480 more background jobs in the tree/);
    const oldModel = model();
    const review = shown(reviewId(0));
    const retainedToken = shown(reviewId(1)).token;
    const message = { type: 'act', revision: oldModel.revision, key: review.token };
    assert(review.token);
    assert(!shown(reviewId(32)));
    host.setPicker((choices) =>
      choices.includes('review') ? 'review' : 'Decline this staged edit',
    );
    await host.send(message);
    assert.equal(jobs.get(reviewId(0)).state, 'cancelled');
    assert(shown(reviewId(32)));
    assert.equal(shown(reviewId(0)), undefined);
    assert.equal(shown(reviewId(1)).token, retainedToken);
    await host.send({ ...message, revision: model().revision });
    assert.equal(jobs.get(reviewId(1)).state, 'waiting_for_approval');
    report.nextReviewAdvanced = true;
    if (render) {
      await verifyRender(oldModel, model(), retainedToken, report.summary);
      report.focusRetainedAtBothWidths = true;
    }
    const queued = shownQueue(queueId(0));
    assert(queued?.token);
    host.setPicker(() => 'resume');
    await host.send({ type: 'act', revision: model().revision, key: queued.token });
    assert.equal(queue.status(queueId(0)).state, 'queued');
    assert(shownQueue(queueId(30)));
    report.nextPausedJobAdvanced = true;
  } else {
    assert.equal(report.dashboardReviews, 0);
    assert.equal(report.dashboardPausedQueue, 0);
    assert(!report.runningQueueJobShown && !report.uncertainQueueJobShown);
    assert(!report.oldestReviewShown && !report.oldestPausedJobShown);
    assert.equal(report.summary, undefined);
  }
  console.log(JSON.stringify(report));
} finally {
  host?.close();
  queue.close();
  workspace.close();
  rmSync(root, { recursive: true, force: true });
}
