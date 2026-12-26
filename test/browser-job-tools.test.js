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

test('cancellation during bridge negotiation cannot enqueue a durable browser workflow', async (t) => {
  const directory = join(root, 'queue');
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
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let receivedSignal;
  t.mock.method(BrowserClient.prototype, 'connect', async (signal) => {
    receivedSignal = signal;
    entered.resolve();
    await finish.promise;
  });
  const controller = new AbortController();
  const pending = tools.get('runtime_browser_submit')(
    {
      id: randomUUID(),
      workflow: { url: 'https://example.test', steps: [{ action: 'observe' }] },
    },
    { signal: controller.signal },
  );
  await entered.promise;
  controller.abort();
  finish.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(receivedSignal, controller.signal);
  assert.equal(queue.db.prepare('SELECT COUNT(*) AS count FROM job').get().count, 0);
  const next = new AbortController();
  const id = randomUUID();
  await tools.get('runtime_browser_submit')(
    {
      id,
      workflow: { url: 'https://example.test', steps: [{ action: 'observe' }] },
    },
    { signal: next.signal },
  );
  assert.equal(receivedSignal, next.signal);
  assert.equal(queue.status(id).state, 'queued');
  assert.equal(queue.db.prepare('SELECT COUNT(*) AS count FROM job').get().count, 1);
});
