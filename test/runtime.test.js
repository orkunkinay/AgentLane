import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';

test('a staged edit retries brief commit-fence contention within its original authority', () => {
  const output = execFileSync(
    process.execPath,
    [
      'experiments/workspace-commit-fence-retry.mjs',
      '--require-retry',
      '--inject-parent-contention',
    ],
    { encoding: 'utf8', timeout: 15000 },
  );
  const { cases } = JSON.parse(output);
  assert.equal(cases.filter(({ originalEditCommitted }) => originalEditCommitted).length, 1);
  assert.equal(cases.find(({ mode }) => mode === 'sustained').lateFenceRefusals, 4);
  assert(cases.every(({ peerCommitted }) => peerCommitted));
  const takeover = cases.find(({ mode }) => mode === 'workspace-takeover');
  assert(takeover.parentBusyRefusals > 0);
  assert.equal(takeover.ownershipEpoch, 2);
});

test('a saturated runtime returns a capacity receipt and releases slots after results settle', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/runtime-capacity.mjs', '--require-receipt'],
    {
      encoding: 'utf8',
      timeout: 14000,
    },
  );
  const probe = JSON.parse(output);
  assert.equal(probe.code, 'RUNTIME_CAPACITY');
  assert.equal(probe.runningDuringProbe, 8);
  assert.equal(probe.refusedEffectsBeforeRetry, 0);
  assert.equal(probe.effectsAfterRecovery, 9);
});

test('assistance advances known history writes and waits on an uncertain or active action', () => {
  const args = [
    'experiments/runtime-registry-settlement.mjs',
    '--require-settlement',
    '--handoff-priority',
    '--require-priority',
  ];
  for (const variant of [[], ['--uncertain']]) {
    execFileSync(process.execPath, [...args, ...variant], { timeout: 14000 });
  }
});

test('assistance reserves an adapter briefly and releases it on timeout or cancellation', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/runtime-handoff-admission.mjs', '--require-priority', '--synchronize'],
    {
      encoding: 'utf8',
      timeout: 14000,
    },
  );
  const probe = JSON.parse(output);
  assert.equal(probe.synchronizedRetry, true);
  assert.equal(probe.competingRefused, 6);
  assert(probe.publishedAfterSettlement && probe.gateReleasedOnTimeoutAndAbort);
});

test('runtime reports failed control registration without advertising adapter access', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-unregistered-'));
  const directory = join(root, 'workspace');
  const config = join(root, 'config.json');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'original' }]);
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(config, JSON.stringify({ workspace: directory, control: join(root, 'missing') }));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root },
      stderr: 'ignore',
    }),
  );
  const status = await client.callTool({ name: 'runtime_status' });
  assert.deepEqual(JSON.parse(status.content[0].text), {
    workspace: 'unavailable',
    control: 'unavailable',
  });
  const discovery = await client.callTool({ name: 'runtime_capabilities' });
  assert.deepEqual(JSON.parse(discovery.content[0].text), []);
  const handoff = await client.callTool({
    name: 'runtime_assistance_status',
    arguments: { id: 'review' },
  });
  assert.equal(handoff.structuredContent?.code, 'CAPABILITY_DENIED');
  assert.equal(workspace.read('note').version, 1);
});

test('runtime rejects misplaced step review options before a workspace edit can be queued', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'runtime-review-'));
  const directory = join(home, 'workspace');
  const config = join(home, 'config.json');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'draft' }]);
  const queue = new WorkspaceJobs(workspace);
  const client = new Client({ name: 'runtime-review', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(config, JSON.stringify({ workspace: directory }), { mode: 0o600 });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { HOME: home, AGENTLANE_STATE_DIR: home },
    }),
  );
  const submit = (args) =>
    client.callTool({
      name: 'runtime_execute',
      arguments: { adapter: 'workspace', intent: 'submit', arguments: args },
    });
  const step = { name: 'note', version: 1, body: 'edited' };
  for (const args of [
    { id: 'typo', steps: [{ ...step, reveiw: true }] },
    { id: 'top', review: true, steps: [step] },
  ]) {
    const reply = await submit(args);
    if (!reply.isError) {
      queue.tick();
      assert.fail('Unexpected queued edit. Document version ' + workspace.read('note').version);
    }
    assert.match(reply.content[0].text, /Unexpected argument/);
    assert.throws(() => queue.get(args.id), /Unknown job/);
  }
  const reply = await submit({ id: 'correct', steps: [{ ...step, review: true }] });
  assert(!reply.isError, reply.content[0].text);
  assert(queue.tick());
  assert.equal(queue.get('correct').state, 'waiting_for_approval');
  assert.equal(workspace.read('note').version, 1);
});

test('runtime routes authorized semantic edits and denies unavailable targets', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-'));

  const dir = join(root, 'files'),
    file = join(root, 'config.json');
  new Workspace(dir, [{ name: 'document', body: 'unsaved fixture' }]).close();
  const control = join(root, 'control');
  const registry = new ControlRegistry(control, true);

  writeFileSync(
    file,
    JSON.stringify({
      workspace: dir,
      control,
      terminal: { socket: join(root, 'missing.sock'), image: 'sha256:' + '0'.repeat(64) },
    }),
  );
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    registry.close();
    rmSync(root, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', file],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const call = (adapter, intent, args) =>
    client.callTool({ name: 'runtime_execute', arguments: { adapter, intent, arguments: args } });
  const status = await client.callTool({ name: 'runtime_status', arguments: {} });
  assert.deepEqual(JSON.parse(status.content[0].text), {
    workspace: 'connected',
    terminal: 'unavailable',
  });
  const [agent] = registry.list();
  assert.equal(agent.adapters, 'workspace');
  registry.set(agent.id, 'paused');
  const refusedEdit = (version) =>
    call('workspace', 'edit', { name: 'document', version, body: 'blocked' });
  function assertRefusal(reply, code, { humanActionRequired = false, retrySafe = false } = {}) {
    assert.equal(reply.isError, true);
    assert.equal(reply.structuredContent?.code, code);
    assert.equal(reply.structuredContent.mayHaveExecuted, false);
    assert.equal(reply.structuredContent.humanActionRequired, humanActionRequired);
    assert.equal(reply.structuredContent.retrySafe, retrySafe);
  }
  assertRefusal(await refusedEdit(1), 'RUNTIME_PAUSED', { humanActionRequired: true });
  registry.set(agent.id, 'enabled');
  const observed = await call('workspace', 'observe', { name: 'document' });
  assert.equal(JSON.parse(observed.content[0].text).body, 'unsaved fixture');
  assert.equal(
    (await call('workspace', 'edit', { name: 'document', body: 'new', version: 1 })).isError,
    undefined,
  );
  assert.ok((await call('terminal', 'run', { script: 'true' })).isError);
  assert.deepEqual(
    registry.history(agent.id).map((a) => [a.intent, a.outcome]),
    [
      ['edit', 'acknowledged'],
      ['observe', 'acknowledged'],
      ['edit', 'operator pause'],
    ],
  );
  assert.equal(registry.attentionSummary().admissions['operator pause'], 1);
  const routed = await client.callTool({
    name: 'runtime_observe',
    arguments: { adapter: 'workspace', name: 'document', need: 'state' },
  });
  assert.equal(routed.structuredContent.observation.kind, 'structured');
  assert.equal(JSON.parse(routed.content[0].text).body, 'new');
  const assistance = () =>
    client.callTool({
      name: 'runtime_request_assistance',
      arguments: { adapter: 'workspace', id: 'review', reason: 'manual_review' },
    });
  assert.equal(JSON.parse((await assistance()).content[0].text).state, 'waiting');
  assertRefusal(
    await call('workspace', 'observe', { name: 'document' }),
    'HUMAN_HANDOFF_REQUIRED',
    {
      humanActionRequired: true,
    },
  );
  assert.equal(registry.pendingHandoffs().length, 1);
  registry.decideHandoff(agent.id, 'review', 'take');
  assertRefusal(await refusedEdit(2), 'HUMAN_HANDOFF_REQUIRED', { humanActionRequired: true });
  registry.decideHandoff(agent.id, 'review', 'handback');
  assert.equal(JSON.parse((await assistance()).content[0].text).state, 'returned');
  assert.deepEqual(registry.pendingHandoffs(), []);
  assert.equal(registry.attentionSummary().admissions['human handoff'], 2);
  assert.equal(registry.attentionSummary().requests.returned, 1);
  const running = Array.from({ length: 8 }, () => registry.begin(agent.id, 'workspace', 'observe'));
  assertRefusal(await refusedEdit(2), 'RUNTIME_CAPACITY', { retrySafe: true });
  assert.equal(registry.attentionSummary().admissions['capacity limit'], 1);
  for (const action of running) registry.finish(action, 0, 'acknowledged');
  const submit = (id) =>
    call('workspace', 'submit', { id, steps: [{ name: 'document', version: 2, body: id }] });
  const controlJob = (id, action) => call('workspace', 'control', { id, action });
  assert.ok(!(await submit('cancel-me')).isError);
  assert.ok(!(await submit('pause-me')).isError);
  writeFileSync(join(root, 'attention-paused'), '');
  const cancelled = await controlJob('cancel-me', 'cancel');
  assert.ok(!cancelled.isError, cancelled.content[0].text);
  assert.equal(JSON.parse(cancelled.content[0].text).state, 'cancelled');
  const paused = await controlJob('pause-me', 'pause');
  assert.ok(!paused.isError, paused.content[0].text);
  assert.equal(JSON.parse(paused.content[0].text).state, 'suspended');
  assert.match(
    (await controlJob('pause-me', 'resume')).content[0].text,
    /Attention Firewall: suspended/,
  );
  assert.ok((await submit('blocked')).isError);
  assert.ok((await call('workspace', 'edit', { name: 'document', body: 'x', version: 2 })).isError);
  assert.equal(
    JSON.parse((await call('workspace', 'observe', { name: 'document' })).content[0].text).body,
    'new',
  );
});
