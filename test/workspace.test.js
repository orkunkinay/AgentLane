import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Workspace, WorkspaceCommitRolledBack } from '../src/workspace.js';
import { WorkspaceJobs } from '../src/workspace-jobs.js';
import { attentionControl } from '../src/attention-control.js';
import { ControlRegistry } from '../src/control-registry.js';
import { editorBinary } from '../src/appkit-editor.js';

const sampler = fileURLToPath(new URL('./fixtures/workspace-resources.mjs', import.meta.url));

test('concurrent workspace connections fence stale edits and recover committed versions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'example.txt'),
    dir = join(root, 'state');
  writeFileSync(source, 'initial');
  const a = new Workspace(dir, [source]),
    b = new Workspace(dir);
  assert.equal(b.read('example.txt').version, 1);
  assert.equal(a.edit('example.txt', 1, 'changed').version, 2);
  assert.throws(() => b.edit('example.txt', 1, 'stale'), /version/);
  assert.throws(() => b.edit('example.txt', 2, 'x'.repeat(65537)), /bytes/);
  a.close();
  b.close();
  const resumed = new Workspace(dir);
  assert.equal(resumed.changes('example.txt').original, 'initial');
  assert.equal(resumed.read('example.txt').body, 'changed');
  assert.equal(readFileSync(source, 'utf8'), 'initial');
  assert.throws(() => resumed.read(source), /Unknown/);
  resumed.close();
  symlinkSync(source, join(root, 'link'));
  assert.throws(() => new Workspace(join(root, 'second'), [join(root, 'link')]));
});

test('workspace writer admission can be cancelled and a busy commit is not replayed', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-writer-admission-'));
  const directory = join(root, 'stage');
  const reader = new Workspace(directory, [{ name: 'note', body: 'initial' }]);
  const writer = new Workspace(directory);
  t.after(() => {
    writer.close();
    reader.close();
    rmSync(root, { recursive: true, force: true });
  });
  let calls = 0;
  const edit = () => {
    calls++;
    return writer.edit('note', 1, 'updated');
  };
  const cancellation = new AbortController();
  reader.db.exec('BEGIN IMMEDIATE');
  try {
    const pending = writer.transactionWhenAvailable(edit, cancellation.signal);
    assert.equal(calls, 0);
    cancellation.abort();
    await assert.rejects(pending, (error) => error.details?.code === 'OPERATION_CANCELLED');
    assert.equal(reader.read('note').version, 1);
  } finally {
    reader.db.exec('ROLLBACK');
  }
  assert.equal(calls, 0);

  reader.db.exec('BEGIN');
  try {
    reader.read('note');
    await assert.rejects(
      writer.transactionWhenAvailable(edit),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details.retrySafe === true,
    );
    assert.equal(calls, 1);
    assert.equal(reader.read('note').version, 1);
  } finally {
    reader.db.exec('ROLLBACK');
  }
  assert.equal((await writer.transactionWhenAvailable(edit)).version, 2);
  assert.equal(calls, 2);
});

test('workspace admission snapshots read through reserved writers and fail closed on exclusive locks', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-epoch-'));
  const directory = join(root, 'staged');
  const holder = new Workspace(directory, [{ name: 'note', body: 'initial' }]);
  const pending = new Workspace(directory);
  t.after(() => {
    pending.close();
    holder.close();
    rmSync(root, { recursive: true, force: true });
  });
  const timeout = () => pending.db.prepare('PRAGMA busy_timeout').get().timeout;
  const original = timeout();
  assert(original > 0);
  holder.db.exec('BEGIN IMMEDIATE');
  try {
    assert.equal(pending.admissionEpoch(), 0);
    assert.equal(timeout(), original);
    holder.hold(true);
    holder.hold(false);
  } finally {
    holder.db.exec('COMMIT');
  }
  holder.db.exec('BEGIN EXCLUSIVE');
  try {
    assert.throws(
      () => pending.admissionEpoch(),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details.retrySafe,
    );
    assert.equal(timeout(), original);
  } finally {
    holder.db.exec('ROLLBACK');
  }
  assert.equal(pending.admissionEpoch(), 2);
});

test('reopening a workspace reads through a reserved lock and repairs missing control records', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-reopen-'));
  const directory = join(root, 'stage');
  const holder = new Workspace(directory, [{ name: 'note', body: 'initial' }]);
  t.after(() => {
    holder.close();
    rmSync(root, { recursive: true, force: true });
  });
  holder.hold(true);
  holder.setReview(true);
  holder.db.exec('BEGIN IMMEDIATE');
  try {
    const observer = new Workspace(directory, [], { waitForLocks: false });
    try {
      assert.deepEqual(observer.ownership(), holder.ownership());
      assert(observer.requiresReview());
      assert.equal(observer.read('note').version, 1);
    } finally {
      observer.close();
    }
  } finally {
    holder.db.exec('ROLLBACK');
  }
  holder.db.exec('DELETE FROM permission');
  const repaired = new Workspace(directory);
  try {
    assert.deepEqual(repaired.ownership(), holder.ownership());
    assert.equal(repaired.requiresReview(), false);
  } finally {
    repaired.close();
  }
});

test('stdio MCP edits are durable across a server restart', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'lane-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'state'),
    source = join(root, 'note');
  writeFileSync(source, 'one');
  new Workspace(dir, [source]).close();
  async function connect() {
    const client = new Client({ name: 'fixture', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', sampler, 'src/workspace-mcp.js', dir],
        env: {
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'resource-samples'),
        },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  const first = await connect();
  const edit = { name: 'workspace_edit', arguments: { name: 'note', version: 1, body: 'two' } };
  assert.ok(!(await first.callTool(edit)).isError);
  await first.close();
  const second = await connect();
  assert.ok((await second.callTool(edit)).isError);
  const comparison = await second.callTool({ name: 'workspace_diff', arguments: { name: 'note' } });
  assert.ok(!comparison.isError, comparison.content[0].text);
  const diff = JSON.parse(comparison.content[0].text);
  assert.equal(diff.version, 2);
  assert(
    readFileSync(join(root, 'resource-samples'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
      .some((row) => row.sensor === 'free' && row.value === 1024 ** 3),
  );
  assert.match(diff.diff, /^-one$/m);
  assert.match(diff.diff, /^\+two$/m);
  const read = await second.callTool({ name: 'workspace_read', arguments: { name: 'note' } });
  assert.deepEqual(JSON.parse(read.content[0].text), { body: 'two', version: 2 });
});

test(
  'AppKit MCP click after a line appends before CRLF with a fresh frame',
  { skip: process.platform !== 'darwin' || !existsSync(editorBinary) },
  async (t) => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const root = mkdtempSync(join(tmpdir(), 'workspace-mcp-hit-'));
    const directory = join(root, 'workspace');
    const workspace = new Workspace(directory, [{ name: 'note', body: 'left\r\nright' }]);
    const client = new Client({ name: 'fixture', version: '1' });
    t.after(async () => {
      await client.close();
      workspace.close();
      rmSync(root, { recursive: true, force: true });
    });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', sampler, 'src/workspace-mcp.js', directory],
        env: {
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'resource-samples'),
        },
      }),
    );
    const observe = async () => {
      const reply = await client.callTool({
        name: 'workspace_editor_observe',
        arguments: { name: 'note', top: 10_000_000 },
      });
      assert.ok(!reply.isError, reply.content[0].text);
      return JSON.parse(reply.content[1].text);
    };
    const input = (args) => client.callTool({ name: 'workspace_editor_input', arguments: args });
    const { frame } = await observe();
    const clicked = await input({ frame, action: 'click', x: 990, y: 20 });
    assert.ok(!clicked.isError, clicked.content[0].text);
    assert.equal(
      (await input({ frame, action: 'insert', text: 'stale' })).structuredContent.code,
      'OBSERVATION_REQUIRED',
    );
    const next = await observe();
    assert.deepEqual(next.selection, { offset: 4, length: 0 });
    const inserted = await input({ frame: next.frame, action: 'insert', text: '😀' });
    assert.ok(!inserted.isError, inserted.content[0].text);
    assert.deepEqual(JSON.parse(inserted.content[0].text).selection, { offset: 6, length: 0 });
    assert.deepEqual({ ...workspace.read('note') }, { body: 'left😀\r\nright', version: 2 });
  },
);

async function assertBlockedEdit(t, editor, applyControl) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'workspace-mcp-pause-'));
  const directory = join(root, 'workspace');
  const admitted = join(root, 'admitted');
  const gate = join(root, 'writer-held');
  const preload = join(root, 'preload.mjs');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const client = new Client({ name: 'fixture', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(
    preload,
    `
      import { existsSync, writeFileSync } from 'node:fs';
      import { Workspace, WorkspaceCommitRolledBack } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/workspace.js')).href)};
      const prototype = Workspace.prototype;
      // Pause before the write begins in either implementation.
      const entry = typeof prototype.transaction === 'function' ? 'transaction' : 'edit';
      const write = prototype[entry];
      prototype[entry] = function (...args) {
        prototype[entry] = write;
        writeFileSync(${JSON.stringify(admitted)}, '');
        const sleep = new Int32Array(new SharedArrayBuffer(4));
        const deadline = performance.now() + 4000;
        while (!existsSync(${JSON.stringify(gate)})) {
          if (performance.now() >= deadline) throw Error('Writer did not acquire the lock');
          Atomics.wait(sleep, 0, 0, 5);
        }
        return write.apply(this, args);
      };
    `,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', sampler, '--import', preload, 'src/workspace-mcp.js', directory],
      env: {
        AGENTLANE_STATE_DIR: root,
        AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'resource-samples'),
      },
    }),
  );
  async function edit() {
    if (!editor)
      return client.callTool({
        name: 'workspace_edit',
        arguments: { name: 'note', version: 1, body: 'after' },
      });
    const renderStarted = performance.now();
    const observed = await client.callTool({
      name: 'workspace_editor_observe',
      arguments: { name: 'note' },
    });
    t.diagnostic(
      JSON.stringify({
        editorObservationMs: Math.round(performance.now() - renderStarted),
        code: observed.structuredContent?.code ?? (observed.isError ? 'UNCLASSIFIED' : 'COMPLETED'),
      }),
    );
    assert.ok(!observed.isError, observed.content[0].text);
    const { frame } = JSON.parse(observed.content[1].text);
    return client.callTool({
      name: 'workspace_editor_input',
      arguments: { frame, action: 'insert', text: 'after' },
    });
  }
  let early;
  const pending = edit().then(
    (reply) => {
      early = { reply };
      return reply;
    },
    (error) => {
      early = { error };
      throw error;
    },
  );
  // Observe an early renderer failure while coordinating writer admission.
  // Keep the original error and never replay the edit to reach the witness.
  pending.catch(() => {});
  const deadline = performance.now() + 5000;
  while (!existsSync(admitted) && !early && performance.now() < deadline) await delay(10);
  if (early?.error) throw early.error;
  assert.ok(existsSync(admitted), early?.reply?.content[0]?.text ?? 'Expected writer admission');
  let control;
  workspace.db.exec('BEGIN IMMEDIATE');
  try {
    writeFileSync(gate, '');
    control = applyControl(workspace, root);
  } finally {
    workspace.db.exec('COMMIT');
  }
  const refused = await pending;
  assert.deepEqual({ ...workspace.read('note') }, { body: 'before', version: 1 });
  assert.ok(refused.isError);
  assert.match(refused.content[0].text, control.reason);
  control.release();
  const admittedEdit = await edit();
  assert.ok(!admittedEdit.isError, admittedEdit.content[0].text);
  assert.deepEqual(
    { ...workspace.read('note') },
    { body: editor ? 'afterbefore' : 'after', version: 2 },
  );
}

const editControls = {
  'rapid pause and resume': (_, root) => {
    attentionControl('pause', root);
    attentionControl('resume', root);
    return { reason: /Attention Firewall: paused during admission/, release() {} };
  },
  'emergency pause': (_, root) => {
    attentionControl('pause', root);
    return {
      reason: /Attention Firewall: suspended/,
      release: () => attentionControl('resume', root),
    };
  },
  'operator takeover': (workspace) => {
    workspace.hold(true);
    return { reason: /Human has taken over/, release: () => workspace.hold(false) };
  },
  'rapid takeover and handback': (workspace) => {
    workspace.hold(true);
    workspace.hold(false);
    return { reason: /Workspace ownership changed/, release() {} };
  },
  'required review': (workspace) => {
    workspace.setReview(true);
    return { reason: /Human review required/, release: () => workspace.setReview(false) };
  },
};

for (const [name, applyControl] of Object.entries(editControls)) {
  test(`direct MCP edits respect ${name} after waiting for the workspace writer lock`, (t) =>
    assertBlockedEdit(t, false, applyControl));
  test(
    `AppKit MCP inserts respect ${name} after rendering and waiting for the writer lock`,
    {
      skip: process.platform !== 'darwin' || !existsSync(editorBinary),
    },
    (t) => assertBlockedEdit(t, true, applyControl),
  );
}

test('two granted MCP clients preserve competing edits and review receipts', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'workspace-mcp-conflict-'));
  const directory = join(root, 'workspace');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const clients = ['first', 'second'].map((name) => new Client({ name, version: '1' }));
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  await Promise.all(
    clients.map((client) =>
      client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ['--import', sampler, 'src/workspace-mcp.js', directory],
          env: {
            HOME: root,
            AGENTLANE_STATE_DIR: root,
            AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'resource-samples'),
          },
        }),
      ),
    ),
  );
  // A reserved writer allows both real ownership reads but prevents the
  // first edit from committing before the second one has been admitted.
  workspace.db.exec('BEGIN IMMEDIATE');
  const proposals = ['from one', 'from two'];
  const pendingEdits = clients.map((client, i) =>
    client.callTool({
      name: 'workspace_edit',
      arguments: { name: 'note', version: 1, body: proposals[i] },
    }),
  );
  try {
    // Each connection refuses a second edit while its first one waits.
    // This impossible version cannot change the fixture even if misordered.
    const probes = await Promise.all(
      clients.map((client) =>
        client.callTool({
          name: 'workspace_edit',
          arguments: { name: 'note', version: Number.MAX_SAFE_INTEGER, body: 'never applied' },
        }),
      ),
    );
    for (const probe of probes) {
      assert.equal(probe.structuredContent?.code, 'RESOURCE_BUSY');
      assert.equal(probe.structuredContent.mayHaveExecuted, false);
      assert.match(probe.content[0].text, /staged edit is waiting/);
    }
  } finally {
    workspace.db.exec('ROLLBACK');
  }
  const results = await Promise.all(pendingEdits);
  assert.equal(results.filter((result) => result.isError).length, 1);
  const lost = results.findIndex((result) => result.isError);
  assert.match(results[lost].content[0].text, /version changed/);
  assert.deepEqual({ ...workspace.read('note') }, { body: proposals[1 - lost], version: 2 });

  const jobs = new WorkspaceJobs(workspace);
  const submitReview = async (id, version) => {
    const result = await clients[0].callTool({
      name: 'job_submit',
      arguments: { id, steps: [{ name: 'note', version, body: 'proposed edit', review: true }] },
    });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(jobs.tick(), true);
    return jobs.review(id);
  };
  const compete = async (version, body) => {
    const result = await clients[1].callTool({
      name: 'workspace_edit',
      arguments: { name: 'note', version, body },
    });
    assert.ok(!result.isError, result.content[0].text);
  };
  const beforeApproval = await submitReview('before-approval', 2);
  await compete(2, 'written before approval');
  assert.throws(
    () => jobs.decide(beforeApproval.id, beforeApproval.receipt, true),
    /Review is stale/,
  );
  const stale = jobs.review(beforeApproval.id);
  assert.throws(() => jobs.decide(stale.id, stale.receipt, true), /staged document changed/);
  assert.equal(jobs.get(stale.id).progress, 0);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'written before approval', version: 3 });

  const afterApproval = await submitReview('after-approval', 3);
  assert.equal(jobs.decide(afterApproval.id, afterApproval.receipt, true).state, 'queued');
  await compete(3, 'written after approval');
  assert.equal(jobs.tick(), true);
  assert.equal(jobs.get(afterApproval.id).state, 'failed');
  assert.equal(jobs.get(afterApproval.id).progress, 0);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'written after approval', version: 4 });
});

test('workspace MCP high memory pressure refuses diff and rendering without dispatch or staged mutation', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const root = mkdtempSync(join(tmpdir(), 'workspace-pressure-'));
  const directory = join(root, 'workspace'),
    samples = join(root, 'resource-samples');
  const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const client = new Client({ name: 'pressure-fixture', version: '1' });
  t.after(async () => {
    await client.close();
    workspace.close();
    rmSync(root, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', sampler, 'src/workspace-mcp.js', directory],
      env: {
        AGENTLANE_STATE_DIR: root,
        AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: samples,
        AGENTLANE_WORKSPACE_FIXTURE_PRESSURE: 'high',
      },
    }),
  );
  const tools = await client.listTools();
  for (const name of ['workspace_diff', 'workspace_editor_observe', 'workspace_preview'].filter(
    (name) => tools.tools.some((tool) => tool.name === name),
  )) {
    const reply = await client.callTool({ name, arguments: { name: 'note' } });
    assert(reply.isError);
    assert.equal(reply.structuredContent.code, 'RESOURCE_BUSY');
    assert.match(reply.content[0].text, /Attention Firewall: memory pressure/);
  }
  const decisions = JSON.parse(
    (await client.callTool({ name: 'runtime_decisions', arguments: {} })).content[0].text,
  );
  assert(decisions.length > 0);
  assert(decisions.every((row) => row.decision === 'memory pressure'));
  const readings = readFileSync(samples, 'utf8').trim().split('\n').map(JSON.parse);
  assert(readings.some((row) => row.sensor === 'free' && row.value === 0));
  assert.equal(readings.filter((row) => row.sensor === 'helper').length, 0);
  assert.deepEqual({ ...workspace.read('note') }, { body: 'before', version: 1 });
  const read = await client.callTool({ name: 'workspace_read', arguments: { name: 'note' } });
  assert(!read.isError);
  assert.deepEqual(JSON.parse(read.content[0].text), { body: 'before', version: 1 });
});

test('reader contention retries only a rolled-back staged commit and rechecks the version', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-reader-'));
  const directory = join(root, 'state');
  const writer = new Workspace(directory, [{ name: 'note', body: 'before' }]);
  const reader = new Workspace(directory);
  t.after(() => {
    reader.close();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  });
  reader.db.exec('BEGIN');
  reader.read('note');
  let attempts = 0;
  const result = await writer.transactionWhenAvailable(
    () => {
      attempts++;
      return writer.edit('note', 1, 'after');
    },
    undefined,
    {
      retryAfterRollback(error) {
        assert(error instanceof WorkspaceCommitRolledBack);
        assert.deepEqual({ ...reader.read('note') }, { body: 'before', version: 1 });
        reader.db.exec('ROLLBACK');
        assert.deepEqual({ ...writer.read('note') }, { body: 'before', version: 1 });
        return true;
      },
    },
  );
  assert.equal(attempts, 2);
  assert.equal(result.version, 2);
  assert.deepEqual({ ...reader.read('note') }, { body: 'after', version: 2 });
});

for (const [operation, interruption] of [
  ['submit', 'pause and resume'],
  ['resume', 'pause and resume'],
  ['submit', 'rapid takeover and handback'],
  ['resume', 'rapid takeover and handback'],
  ['priority', 'rapid takeover and handback'],
])
  test(`workspace job ${operation} respects ${interruption} while waiting for its writer`, async (t) => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const root = mkdtempSync(join(tmpdir(), 'workspace-job-admission-'));
    const directory = join(root, 'workspace');
    const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
    const jobs = new WorkspaceJobs(workspace);
    const steps = [{ name: 'note', version: 1, body: 'after' }];
    if (operation !== 'submit') jobs.submit('edit', steps);
    if (operation === 'resume') jobs.control('edit', 'pause');
    const marker = join(root, 'admitted'),
      gate = join(root, 'gate'),
      preload = join(root, 'preload.mjs');
    writeFileSync(
      preload,
      `
      import { existsSync, writeFileSync } from 'node:fs';
      import { Workspace } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/workspace.js')).href)};
      const method = 'transactionWhenAvailable';
      const original = Workspace.prototype[method];
      Workspace.prototype[method] = function (...args) {
        writeFileSync(${JSON.stringify(marker)}, '');
        const deadline = performance.now() + 5000;
        const sleep = new Int32Array(new SharedArrayBuffer(4));
        while (!existsSync(${JSON.stringify(gate)})) {
          if (performance.now() > deadline) throw Error('Gate timeout');
          Atomics.wait(sleep, 0, 0, 5);
        }
        return original.apply(this, args);
      };
    `,
    );
    const client = new Client({ name: 'fixture', version: '1' });
    t.after(async () => {
      await client.close();
      workspace.close();
      rmSync(root, { recursive: true, force: true });
    });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', sampler, '--import', preload, 'src/workspace-mcp.js', directory],
        env: {
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'samples'),
        },
      }),
    );
    const request =
      operation === 'submit'
        ? { name: 'job_submit', arguments: { id: 'edit', steps } }
        : {
            name: 'job_control',
            arguments: {
              id: 'edit',
              action: operation,
              ...(operation === 'priority' ? { priority: 4 } : {}),
            },
          };
    const pending = client.callTool(request);
    const deadline = performance.now() + 5000;
    while (!existsSync(marker)) {
      assert(performance.now() < deadline);
      await delay(10);
    }
    workspace.db.exec('BEGIN IMMEDIATE');
    try {
      writeFileSync(gate, '');
      if (interruption === 'pause and resume') {
        attentionControl('pause', root);
        attentionControl('resume', root);
      } else {
        workspace.hold(true);
        workspace.hold(false);
      }
      await delay(40);
    } finally {
      workspace.db.exec('COMMIT');
    }
    const reply = await pending;
    assert.equal(jobs.list().length, operation === 'submit' ? 0 : 1);
    if (operation === 'resume') assert.equal(jobs.get('edit').state, 'suspended');
    if (operation === 'priority') assert.equal(jobs.get('edit').priority, 0);
    assert.equal(workspace.read('note').version, 1);
    assert.equal(reply.isError, true);
    assert.match(JSON.stringify(reply), /OPERATION_CANCELLED/);
    const renewed = await client.callTool(request);
    assert(!renewed.isError);
    assert.equal(jobs.get('edit').state, 'queued');
    if (operation === 'priority') assert.equal(jobs.get('edit').priority, 4);
  });

for (const interruption of ['none', 'request', 'operator', 'shutdown'])
  test(`workspace queue reader contention ${interruption !== 'none' ? 'honors ' + interruption + ' cancellation' : 'preserves later same-connection cancellation order'}`, async (t) => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    const root = mkdtempSync(join(tmpdir(), 'workspace-job-reader-'));
    const directory = join(root, 'workspace');
    const workspace = new Workspace(directory, [{ name: 'note', body: 'before' }]);
    const jobs = new WorkspaceJobs(workspace);
    const control =
      interruption === 'operator' ? new ControlRegistry(join(root, 'control'), true) : undefined;
    const identity = control?.start(['workspace']);
    const reader = new Workspace(directory);
    const marker = join(root, 'admitted'),
      gate = join(root, 'gate'),
      preload = join(root, 'preload.mjs');
    writeFileSync(
      preload,
      `
      import { existsSync, writeFileSync } from 'node:fs';
      import { WorkspaceJobs } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/workspace-jobs.js')).href)};
      const get = WorkspaceJobs.prototype.get;
      let first = true;
      WorkspaceJobs.prototype.get = function (...args) {
        if (first) {
          first = false;
          if (this.db.prepare('SELECT count(*) AS n FROM job').get().n !== 1) throw Error('Expected provisional insertion');
          writeFileSync(${JSON.stringify(marker)}, '');
          const deadline = performance.now() + 5000;
          const sleep = new Int32Array(new SharedArrayBuffer(4));
          while (!existsSync(${JSON.stringify(gate)})) {
            if (performance.now() > deadline) throw Error('Reader gate timeout');
            Atomics.wait(sleep, 0, 0, 5);
          }
        }
        return get.apply(this, args);
      };
    `,
    );
    const client = new Client({ name: 'reader-fixture', version: '1' });
    t.after(async () => {
      await client.close();
      reader.close();
      workspace.close();
      control?.close();
      rmSync(root, { recursive: true, force: true });
    });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          '--import',
          sampler,
          '--import',
          preload,
          'src/workspace-mcp.js',
          directory,
          ...(control ? [join(root, 'control'), identity] : []),
        ],
        env: {
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'samples'),
        },
      }),
    );
    const controller = new AbortController();
    const pending = client
      .callTool(
        {
          name: 'job_submit',
          arguments: {
            id: 'edit',
            steps: [{ name: 'note', version: 1, body: 'after' }],
          },
        },
        undefined,
        { signal: controller.signal },
      )
      .catch((error) => ({ cancelled: true, error }));
    const deadline = performance.now() + 5000;
    while (!existsSync(marker)) {
      assert(performance.now() < deadline);
      await delay(10);
    }
    reader.db.exec('BEGIN');
    reader.read('note');
    assert.equal(reader.db.prepare('SELECT count(*) AS n FROM job').get().n, 0);
    let cancellation;
    try {
      writeFileSync(gate, '');
      await delay(40);
      if (interruption === 'request') controller.abort();
      else if (interruption === 'operator') control.set(identity, 'cancelled');
      else if (interruption === 'shutdown') cancellation = client.close();
      else {
        const observed = await client.callTool(
          { name: 'workspace_read', arguments: { name: 'note' } },
          undefined,
          { timeout: 1000 },
        );
        assert(!observed.isError);
        assert.equal(JSON.parse(observed.content[0].text).version, 1);
        cancellation = client.callTool({
          name: 'job_control',
          arguments: { id: 'edit', action: 'cancel' },
        });
      }
      await delay(interruption === 'none' ? 30 : 100);
    } finally {
      reader.db.exec('COMMIT');
    }
    const reply = await pending;
    if (interruption === 'shutdown') await cancellation;
    await delay(100);
    if (interruption !== 'none') {
      assert(reply.cancelled || reply.isError);
      assert.equal(jobs.list().length, 0);
    } else {
      assert(!reply.isError);
      assert(!(await cancellation).isError);
      assert.equal(jobs.get('edit').state, 'cancelled');
    }
    assert.equal(workspace.read('note').version, 1);
  });
