import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runWorkspaceHelper } from '../src/workspace-helper.js';

const node = (script, args, options) =>
  runWorkspaceHelper(process.execPath, ['-e', script, ...args], {
    env: {},
    timeout: 3000,
    maxBuffer: 1024,
    ...options,
  });

test('workspace helper preserves binary input and output from valid nonzero exits', async () => {
  const input = Buffer.from([0, 255, 254, 1]);
  const result = await node(
    "process.stdout.write(require('node:fs').readFileSync(0)); process.exitCode = 1",
    [],
    {
      input,
      encoding: 'buffer',
    },
  );
  assert.deepEqual(result, { status: 1, stdout: input });
});

test('workspace helper does not treat timeout or output overflow as a valid exit', async () => {
  const [timeout, overflow] = await Promise.all([
    node('setInterval(() => {}, 1000)', [], { timeout: 80 }),
    node("process.stdout.write('a'.repeat(4096)); process.exitCode = 1", [], {}),
  ]);
  assert.equal(timeout.status, null);
  assert.equal(overflow.status, null);
});

test('workspace helper cancellation waits for the running child to exit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'al-helper-cancel-'));
  const ready = join(directory, 'ready');
  const controller = new AbortController();
  const pending = node(
    "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)",
    [ready],
    { signal: controller.signal },
  );
  const cancelled = assert.rejects(
    pending,
    (error) => error.details?.code === 'OPERATION_CANCELLED',
  );
  try {
    const deadline = performance.now() + 2500;
    let pid;
    while (!pid && performance.now() < deadline) {
      pid = Number(await readFile(ready, 'utf8').catch(() => ''));
      if (!pid) await delay(10);
    }
    assert(pid > 0, 'Expected the helper to start before cancellation');
    controller.abort();
    await cancelled;
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } finally {
    controller.abort();
    await cancelled;
    await rm(directory, { recursive: true, force: true });
  }
});
