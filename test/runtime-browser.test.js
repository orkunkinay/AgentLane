import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ControlRegistry } from '../src/control-registry.js';
import { attentionControl } from '../src/attention-control.js';
import { ExecutionQueue } from '../src/execution-queue.js';
import { createSessionKey } from '../src/session-key.js';

async function fixture(t, { jobs = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'al-receipt-'));
  const control = join(root, 'control');
  const config = join(root, 'runtime.json');
  const key = join(root, 'session.json');
  const registry = new ControlRegistry(control, true);
  const client = new Client({ name: 'runtime-browser', version: '1' });
  const browserEnvironmentId = randomUUID();
  const queue = jobs
    ? new ExecutionQueue(join(root, 'jobs'), root, browserEnvironmentId, true, 'browser')
    : undefined;
  const surface = {
    id: randomUUID(),
    controlEpoch: 0,
    access: 'interact',
    connected: true,
    control: 'AGENT_CONTROL',
  };
  const operationId = randomUUID();
  const requests = [];
  const state = {};
  const server = createServer((socket) => {
    const input = createInterface({ input: socket });
    input.on('line', (line) => {
      const { id, op } = JSON.parse(line);
      const ack = (result) => socket.write(JSON.stringify({ id, result }) + '\n');
      if (op === '__hello') {
        state.beforeHello?.(socket);
        return ack({
          protocol: 2,
          journal: true,
          collaboration: true,
          companionOpenFence: true,
          companionAdoptFence: true,
          browserEnvironmentId,
        });
      }
      if (op === '__resume') return ack({ sessionId: randomUUID(), browserEnvironmentId });
      requests.push(op);
      if (['navigate', 'structure'].includes(op)) return ack({ ok: true });
      if (op === 'status')
        return ack(
          state.status ?? { surface, companionOpenFence: true, companionAdoptFence: true },
        );
      if (op === 'handoff')
        return ack({
          ...surface,
          control: 'HUMAN_CONTROL',
          handoffRequested: true,
          intervention: { id: randomUUID(), state: 'REQUESTED' },
        });
      assert.ok(['open', 'adopt'].includes(op));
      // The journal accepted a request but the final reply is lost.
      socket.end(JSON.stringify({ id, event: 'accepted', operationId }) + '\n');
    });
  });
  t.after(async () => {
    await client.close();
    await new Promise((done) => server.close(done));
    queue?.close();
    registry.close();
    await rm(root, { recursive: true, force: true });
  });
  await createSessionKey(key);
  await writeFile(
    config,
    JSON.stringify({ control, browser: { companions: true, queue: queue?.directory } }),
    {
      mode: 0o600,
    },
  );
  server.listen(join(root, 'browser.sock'));
  await once(server, 'listening');
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', config],
      env: { AGENTLANE_STATE_DIR: root, AGENTLANE_SESSION_FILE: key },
      stderr: 'ignore',
    }),
  );
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const companion = (args) =>
    call('runtime_browser_open_companion', { url: 'https://example.com/', ...args });
  return { root, call, companion, registry, state, requests, operationId, queue };
}

test(
  'a pause and resume during browser negotiation fence the pending durable job',
  { timeout: 15000 },
  async (t) => {
    const { root, call, registry, state, queue } = await fixture(t, { jobs: true });
    const id = randomUUID();
    const submit = () =>
      call('runtime_browser_submit', {
        id,
        workflow: { url: 'https://example.test/', steps: [{ action: 'observe' }] },
      });
    let paused = false;
    state.beforeHello = () => {
      state.beforeHello = undefined;
      attentionControl('pause', root);
      attentionControl('resume', root);
      paused = true;
    };
    const response = await submit();
    assert.equal(paused, true);
    assert.deepEqual(queue.counts(), {});
    assert.equal(response.structuredContent?.code, 'OPERATION_CANCELLED');
    assert.equal(response.structuredContent.mayHaveExecuted, false);
    assert.equal(response.structuredContent.pauseReason, 'generation_changed');
    assert.equal(registry.history(registry.list()[0].id)[0].outcome, 'global pause');
    const fresh = await submit();
    assert(!fresh.isError, fresh.content[0].text);
    assert.deepEqual(queue.counts(), { queued: 1 });
    attentionControl('pause', root);
    const status = await call('runtime_browser_status', { id });
    assert(!status.isError);
    const cancel = await call('runtime_browser_control', { id, action: 'cancel' });
    assert(!cancel.isError, cancel.content[0].text);
    assert.equal(queue.status(id).state, 'cancelled');
  },
);

test(
  'browser job queue contention cannot carry a submission across a global pause',
  { timeout: 30000 },
  async (t) => {
    const { root, call, state, queue } = await fixture(t, { jobs: true });
    const results = [];
    for (const lock of ['writer', 'reader']) {
      const closed = Promise.withResolvers();
      let probes = 0;
      state.beforeHello = (socket) => {
        probes++;
        socket.once('close', closed.resolve);
      };
      // One connection holds a writer reservation or a read snapshot
      // preventing COMMIT. The runtime has a separate process and database.
      queue.db.exec(lock === 'writer' ? 'BEGIN IMMEDIATE' : 'BEGIN; SELECT id FROM job');
      const pending = call('runtime_browser_submit', {
        id: randomUUID(),
        workflow: { url: 'https://example.test/', steps: [{ action: 'observe' }] },
      });
      try {
        await Promise.race([
          closed.promise,
          pending.then(() => {
            throw Error('Submission settled before bridge negotiation');
          }),
        ]);
        // Keep the lock while the runtime moves from negotiation to storage.
        await delay(100);
        attentionControl('pause', root);
        attentionControl('resume', root);
      } finally {
        queue.db.exec('ROLLBACK');
      }
      const reply = await pending;
      results.push({ lock, probes, code: reply.structuredContent?.code, jobs: queue.counts() });
    }
    assert.deepEqual(
      results,
      ['writer', 'reader'].map((lock) => ({
        lock,
        probes: 1,
        code: 'OPERATION_CANCELLED',
        jobs: {},
      })),
    );
  },
);

test(
  'invalid routing hints cannot send a companion command to the primary browser',
  { timeout: 15000 },
  async (t) => {
    const { call, companion, requests } = await fixture(t);
    const command = {
      adapter: 'browser',
      intent: 'navigate',
      arguments: { url: 'https://example.test/' },
    };
    const target = randomUUID();
    const results = [
      await call('runtime_execute', { ...command, targetId: target }),
      await call('runtime_observe', { adapter: 'browser', target }),
      await call('runtime_observe', { adapter: 'browser', name: target }),
      await companion({ offerID: randomUUID() }),
      await call('runtime_request_assistance', {
        adapter: 'browser',
        id: 'companion-review',
        reason: 'manual_review',
        target,
      }),
    ];
    assert.deepEqual(requests, []);
    for (const result of results) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /not dispatched/i);
      assert(!JSON.stringify(result).includes(target));
    }
    const primary = await call('runtime_execute', command);
    assert.ok(!primary.isError);
    assert.deepEqual(requests, ['navigate']);
  },
);

test(
  'a failed Chrome lookup leaves persistent assistance unpublished until the primary is held',
  { timeout: 15000 },
  async (t) => {
    const { call, companion, registry, state, requests } = await fixture(t);
    state.status = { surface: null, surfaceLookupUnavailable: true };
    const handoff = () =>
      call('runtime_request_assistance', {
        adapter: 'browser',
        id: 'review',
        reason: 'manual_review',
      });
    const interrupted = await handoff();
    assert.deepEqual(registry.pendingHandoffs(), []);
    const child = await companion();
    for (const reply of [interrupted, child]) {
      assert.equal(reply.structuredContent?.code, 'RESOURCE_BUSY');
      assert.equal(reply.structuredContent.retrySafe, true);
      assert.equal(reply.structuredContent.mayHaveExecuted, false);
    }
    assert.deepEqual(requests, ['status', 'status']);
    state.status = undefined;
    assert.equal(JSON.parse((await handoff()).content[0].text).state, 'waiting');
    assert.equal(registry.pendingHandoffs().length, 1);
    assert.deepEqual(requests, ['status', 'status', 'status', 'handoff']);
  },
);

test(
  'only confirmed absence permits a new registry-only browser hold',
  { timeout: 15000 },
  async (t) => {
    const { call, registry, state, requests } = await fixture(t);
    const handoff = () =>
      call('runtime_request_assistance', {
        adapter: 'browser',
        id: 'help',
        reason: 'authentication',
      });
    for (const status of [{ surface: null, workspaceState: 'UNAVAILABLE' }, {}]) {
      state.status = status;
      assert.equal((await handoff()).structuredContent?.code, 'RESOURCE_BUSY');
      assert.deepEqual(registry.pendingHandoffs(), []);
    }
    state.status = { surface: null, workspaceState: 'READY' };
    assert.equal(JSON.parse((await handoff()).content[0].text).state, 'waiting');
    assert.equal(registry.pendingHandoffs().length, 1);
    assert.deepEqual(requests, ['status', 'status', 'status']);
  },
);

test(
  'lost companion replies retain journal identity and direct recovery to Chrome setup',
  { timeout: 15000 },
  async (t) => {
    const { call, companion, requests, operationId } = await fixture(t);
    for (const args of [{ offerId: randomUUID() }, {}]) {
      const reply = await companion(args);
      const failure = reply.structuredContent;
      assert.equal(failure?.code, 'OPERATION_OUTCOME_UNKNOWN');
      assert.equal(failure.mayHaveExecuted, true);
      assert.equal(failure.retrySafe, false);
      assert.equal(failure.operationIdSource, 'journal');
      assert.equal(failure.operationId, operationId);
      assert.match(failure.recovery, /Chrome setup/);
      assert.match(failure.recovery, /offer/i);
      assert.match(reply.content[0].text, /Chrome setup/);
      assert.deepEqual(JSON.parse((await call('runtime_browser_targets')).content[0].text), []);
    }
    assert.deepEqual(requests, ['status', 'adopt', 'status', 'open']);
  },
);
