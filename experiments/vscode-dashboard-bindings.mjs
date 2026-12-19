import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ControlRegistry } from '../src/control-registry.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireBinding = process.argv.includes('--require-binding');
const renderFocus = process.argv.includes('--render-focus');
assert(!renderFocus || requireBinding);
const root = mkdtempSync(join(tmpdir(), 'al-vscode-bindings-'));
const resources = [];
const cases = [];
let replacementModels;
let host;

function control(name, owners) {
  const directory = join(root, name);
  const registry = new ControlRegistry(directory, true);
  resources.push(registry);
  for (const [i, owner] of owners.entries()) {
    registry.start(['workspace'], owner);
    registry.requestHandoff(owner, 'workspace', 'review', 'manual_review');
    registry.db.prepare('UPDATE agent SET rss=1048576 WHERE id=?').run(owner);
    registry.db.prepare('UPDATE handoff SET updated=? WHERE agent=?').run(i, owner);
  }
  return { directory, registry, owners };
}

function staged(name, withJob) {
  const directory = join(root, name);
  const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
  resources.push(workspace);
  const jobs = new WorkspaceJobs(workspace);
  if (withJob) jobs.submit('same-job', [{ name: 'note', version: 1, body: 'proposed' }]);
  else workspace.db.exec('DELETE FROM document');
  return { directory, workspace, jobs };
}

function queue(name, id) {
  const directory = join(root, name);
  const queue = new ExecutionQueue(directory, 'fixture', 'fixture', true);
  resources.push(queue);
  queue.submit(id, 'printf fixture');
  return { directory, queue, id };
}

const current = () => host.models.at(-1);

function visible(model) {
  const { status, preview, sections } = model;
  return {
    status,
    preview,
    sections: sections.map(({ rows, ...section }) => ({
      ...section,
      rows: rows.map(({ token, ...row }) => row),
    })),
  };
}

function rowToken(model, section, index = 0) {
  const token = model.sections.find(({ name }) => name === section)?.rows[index]?.token;
  assert(token);
  return token;
}

async function switchResource(name, command, a, b, key, changed, originalIntact) {
  await host.select(command, a.directory);
  const before = current();
  const oldKey = typeof key === 'string' ? key : key(before);
  await host.select(command, b.directory);
  const after = current();
  if (name === 'registry') replacementModels = { before, after };
  assert.deepEqual(visible(after), visible(before));
  await host.send({ type: 'act', revision: before.revision, key: oldKey });
  const staleChangedReplacement = changed();
  assert.equal(staleChangedReplacement, !requireBinding);
  assert(originalIntact());
  if (requireBinding) {
    assert(after.revision > before.revision);
    if (typeof key !== 'string') {
      assert.notEqual(key(after), oldKey);
      await host.send({ type: 'act', revision: after.revision, key: oldKey });
      assert.equal(changed(), false);
    }
    await host.send({
      type: 'act',
      revision: after.revision,
      key: typeof key === 'string' ? key : key(after),
    });
    assert(changed());
    assert(originalIntact());
  }
  cases.push({
    name,
    revisionAdvanced: after.revision > before.revision,
    staleChangedReplacement,
    freshActionVerified: requireBinding || undefined,
  });
}

async function verifyFocus(reorder) {
  const { chromium } = await import('playwright');
  const pagePath = join(root, 'dashboard.html');
  writeFileSync(
    pagePath,
    readFileSync(join(source, 'integrations/vscode/dashboard.html'), 'utf8').replaceAll(
      '{NONCE}',
      'fixture',
    ),
  );
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    async function show(model) {
      await page.evaluate((snapshot) => window.postMessage(snapshot, '*'), model);
      await page.waitForFunction(
        (token) => document.querySelector('.row button')?.dataset.key === token,
        rowToken(model, 'Human assistance'),
      );
    }
    async function reset() {
      await page.goto(pathToFileURL(pagePath).href);
    }
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage() {} });
    });
    await reset();
    await show(replacementModels.before);
    await page.locator('.row button').first().focus();
    await show(replacementModels.after);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), undefined);

    await reset();
    await show(reorder.before);
    const expected = rowToken(reorder.before, 'Human assistance');
    await page.locator('.row button').first().focus();
    await show(reorder.after);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), expected);
    return { replacementReceivedFocus: false, reorderedActionKeptFocus: true };
  } finally {
    await browser.close();
  }
}

try {
  host = await openControlFixture(root, source, { staged: true });
  await host.showDashboard();
  const a = control('registry-a', ['12345678-first']);
  const b = control('registry-b', ['12345678-second']);
  await switchResource(
    'registry',
    'registry',
    a,
    b,
    (model) => rowToken(model, 'Human assistance'),
    () => b.registry.handoffStatus(b.owners[0], 'review').state === 'human_control',
    () => a.registry.handoffStatus(a.owners[0], 'review').state === 'waiting',
  );
  assert(!JSON.stringify(current()).includes(b.owners[0]));

  const ordered = control('registry-ordered', ['98765432-first', '98765432-second']);
  await host.select('registry', ordered.directory);
  const before = current();
  const old = rowToken(before, 'Human assistance');
  ordered.registry.db.prepare('UPDATE handoff SET updated=2 WHERE agent=?').run(ordered.owners[0]);
  await host.execute('refresh');
  const after = current();
  assert.deepEqual(visible(after), visible(before));
  await host.send({ type: 'act', revision: before.revision, key: old });
  const secondChanged = () =>
    ordered.registry.handoffStatus(ordered.owners[1], 'review').state === 'human_control';
  assert.equal(secondChanged(), !requireBinding);
  assert.equal(ordered.registry.handoffStatus(ordered.owners[0], 'review').state, 'waiting');
  if (requireBinding) {
    assert(after.revision > before.revision);
    assert.equal(rowToken(after, 'Human assistance', 1), old);
    await host.send({ type: 'act', revision: after.revision, key: old });
    assert.equal(
      ordered.registry.handoffStatus(ordered.owners[0], 'review').state,
      'human_control',
    );
    assert.equal(secondChanged(), false);
  }
  cases.push({
    name: 'registry reorder',
    revisionAdvanced: after.revision > before.revision,
    staleChangedReplacement: !requireBinding,
    freshActionVerified: requireBinding || undefined,
  });

  host.setPicker((choices) => (choices.includes('cancel') ? 'cancel' : choices[0]));
  const stageA = staged('workspace-a', true),
    stageB = staged('workspace-b', true);
  await switchResource(
    'workspace job',
    'select',
    stageA,
    stageB,
    (model) => rowToken(model, 'Jobs'),
    () => stageB.jobs.get('same-job').state === 'cancelled',
    () => stageA.jobs.get('same-job').state === 'queued',
  );
  if (requireBinding)
    assert.equal(current().sections.find(({ name }) => name === 'Jobs').rows[0].token, undefined);

  const emptyA = staged('empty-a', false),
    emptyB = staged('empty-b', false);
  await switchResource(
    'workspace ownership',
    'select',
    emptyA,
    emptyB,
    'ownership',
    () => emptyB.workspace.isHeld(),
    () => !emptyA.workspace.isHeld(),
  );

  const queueA = queue('queue-a', '12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
  const queueB = queue('queue-b', '12345678-bbbb-4bbb-bbbb-bbbbbbbbbbbb');
  await switchResource(
    'background queue',
    'selectQueue',
    queueA,
    queueB,
    (model) => rowToken(model, 'Jobs'),
    () => queueB.queue.status(queueB.id).state === 'cancelled',
    () => queueA.queue.status(queueA.id).state === 'queued',
  );
  assert(!JSON.stringify(current()).includes(queueB.id));

  const messages = host.models.length;
  await host.execute('refresh');
  assert.equal(host.models.length, messages);
  assert.deepEqual(host.errors, []);
  const focus = renderFocus ? await verifyFocus({ before, after }) : undefined;
  console.log(JSON.stringify({ cases, unchangedRefreshRedrew: false, focus }));
} finally {
  host?.close();
  for (const resource of resources) resource.close();
  rmSync(root, { recursive: true, force: true });
}
