import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const root = await mkdtemp(join(tmpdir(), 'al-browser-submit-'));
process.env.AGENTLANE_STATE_DIR = root;
const { ExecutionQueue } = await import('../src/execution-queue.js');
const { BrowserClient } = await import('../src/client.js');
const { AttentionFirewall } = await import('../src/attention-firewall.js');
const { registerBrowserJobs } = await import('../src/browser-job-tools.js');
after(() => rm(root, { recursive: true, force: true }));

function fixture(t) {
  const directory = join(root, randomUUID());
  new ExecutionQueue(directory, root, 'fixture', true, 'browser').close();
  const tools = new Map();
  const queue = registerBrowserJobs(
    { registerTool: (name, _, callback) => tools.set(name, callback) },
    directory,
    async (_, __, signal, act) => {
      signal.throwIfAborted();
      return act(signal);
    },
  );
  t.after(() => queue.close());
  t.mock.method(AttentionFirewall.prototype, 'require', () => {});
  const submit = (id, signal) =>
    tools.get('runtime_browser_submit')(
      { id, workflow: { url: 'https://example.test', steps: [{ action: 'observe' }] } },
      { signal },
    );
  return { queue, tools, submit };
}

test('cancellation during bridge negotiation cannot enqueue a durable browser workflow', async (t) => {
  const { queue, submit } = fixture(t);
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let receivedSignal;
  t.mock.method(BrowserClient.prototype, 'connect', async (signal) => {
    receivedSignal = signal;
    entered.resolve();
    await finish.promise;
  });
  const controller = new AbortController();
  const pending = submit(randomUUID(), controller.signal);
  await entered.promise;
  controller.abort();
  finish.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(receivedSignal, controller.signal);
  assert.equal(queue.db.prepare('SELECT COUNT(*) AS count FROM job').get().count, 0);
  const next = new AbortController();
  const id = randomUUID();
  await submit(id, next.signal);
  assert.equal(receivedSignal, next.signal);
  assert.equal(queue.status(id).state, 'queued');
  assert.equal(queue.db.prepare('SELECT COUNT(*) AS count FROM job').get().count, 1);
});

test('only the local transaction repeats after a writer conflict or a rolled back commit', async (t) => {
  const { queue, submit } = fixture(t);
  const connect = t.mock.method(BrowserClient.prototype, 'connect', async () => {});
  const peer = ExecutionQueue.openForOperator(queue.directory);
  t.after(() => peer.close());
  const attempt = queue.submit.bind(queue);
  let tried;
  const writes = t.mock.method(queue, 'submit', (...args) => {
    tried.resolve();
    return attempt(...args);
  });
  for (const [i, lock] of ['BEGIN IMMEDIATE', 'BEGIN; SELECT id FROM job'].entries()) {
    tried = Promise.withResolvers();
    const id = randomUUID();
    peer.db.exec(lock);
    const pending = submit(id, new AbortController().signal);
    await tried.promise;
    peer.db.exec('ROLLBACK');
    await pending;
    assert.equal(peer.status(id).state, 'queued');
    assert.deepEqual(peer.counts(), { queued: i + 1 });
    assert.equal(connect.mock.callCount(), i + 1);
    assert.equal(writes.mock.callCount(), (i + 1) * 2);
  }
});

test('a caller can cancel while a competing job writer is active', async (t) => {
  const { queue, submit } = fixture(t);
  t.mock.method(BrowserClient.prototype, 'connect', async () => {});
  const peer = ExecutionQueue.openForOperator(queue.directory);
  t.after(() => peer.close());
  const started = Promise.withResolvers();
  const first = queue.submit.bind(queue);
  const writes = t.mock.method(queue, 'submit', (...args) => {
    started.resolve();
    return first(...args);
  });
  const controller = new AbortController();
  peer.db.exec('BEGIN IMMEDIATE');
  const pending = submit(randomUUID(), controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(
    pending,
    (error) => error.details?.code === 'OPERATION_CANCELLED' && !error.details.mayHaveExecuted,
  );
  peer.db.exec('ROLLBACK');
  assert.deepEqual(peer.counts(), {});
  assert.equal(writes.mock.callCount(), 1);
});

test('a raw busy error after a committed write never authorizes replay', async (t) => {
  const { queue, submit } = fixture(t);
  t.mock.method(BrowserClient.prototype, 'connect', async () => {});
  const first = queue.submit.bind(queue);
  const writes = t.mock.method(queue, 'submit', (...args) => {
    first(...args);
    throw Object.assign(Error('late fixture failure'), { errcode: 5 });
  });
  await assert.rejects(
    submit(randomUUID(), new AbortController().signal),
    (error) =>
      error.details?.code === 'OPERATION_OUTCOME_UNKNOWN' &&
      error.details.mayHaveExecuted &&
      !error.details.retrySafe,
  );
  assert.equal(writes.mock.callCount(), 1);
  assert.deepEqual(queue.counts(), { queued: 1 });
});

test(
  'persistent browser queue contention produces a definite refusal for reads and writes',
  { timeout: 10000 },
  async (t) => {
    const { queue, submit, tools } = fixture(t);
    const connect = t.mock.method(BrowserClient.prototype, 'connect', async () => {});
    const peer = ExecutionQueue.openForOperator(queue.directory);
    t.after(() => peer.close());
    const id = randomUUID();
    const signal = new AbortController().signal;
    peer.db.exec('BEGIN EXCLUSIVE');
    const retryable = (error) =>
      error.details?.code === 'RESOURCE_BUSY' &&
      error.details.retrySafe &&
      !error.details.mayHaveExecuted;
    await Promise.all([
      assert.rejects(submit(id, signal), retryable),
      assert.rejects(tools.get('runtime_browser_status')({ id }, { signal }), retryable),
    ]);
    peer.db.exec('ROLLBACK');
    assert.equal(connect.mock.callCount(), 1);
    assert.deepEqual(peer.counts(), {});
    await submit(id, signal);
    assert.deepEqual(peer.counts(), { queued: 1 });
  },
);

test('a later pause for the same job cannot overtake a waiting resume', async (t) => {
  const { queue, tools } = fixture(t);
  const peer = ExecutionQueue.openForOperator(queue.directory);
  t.after(() => peer.close());
  const id = randomUUID();
  peer.submit(id, 'fixture');
  peer.control(id, 'pause');
  const signal = new AbortController().signal;
  const control = (action) => tools.get('runtime_browser_control')({ id, action }, { signal });
  const attempt = Promise.withResolvers();
  const original = queue.control.bind(queue);
  t.mock.method(queue, 'control', (...args) => {
    attempt.resolve();
    return original(...args);
  });
  peer.db.exec('BEGIN IMMEDIATE');
  const resume = control('resume');
  await attempt.promise;
  peer.db.exec('ROLLBACK');
  const pause = control('pause');
  const results = await Promise.allSettled([resume, pause]);
  assert.equal(peer.status(id).state, 'suspended');
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'fulfilled'],
  );
});
