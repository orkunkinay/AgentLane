import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workspace } from '../src/workspace.js';
import { runWorkspaceHelper } from '../src/workspace-helper.js';

async function runningPid(marker) {
  const deadline = performance.now() + 2500;
  while (performance.now() < deadline) {
    const pid = Number(await readFile(marker, 'utf8').catch(() => ''));
    if (pid > 0) return pid;
    await delay(10);
  }
  assert.fail('Expected the helper to start before cancellation');
}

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
    const pid = await runningPid(ready);
    controller.abort();
    await cancelled;
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } finally {
    controller.abort();
    await cancelled;
    await rm(directory, { recursive: true, force: true });
  }
});

test('closing workspace MCP input terminates its active helper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'al-workspace-disconnect-'));
  const directory = join(root, 'work');
  const preload = join(root, 'hold-diff.mjs');
  const ready = join(root, 'ready');
  const client = new Client({ name: 'workspace-disconnect-fixture', version: '1' });
  let pid;
  try {
    new Workspace(directory, [{ name: 'note', body: 'synthetic' }]).close();
    // Use a bounded synthetic child so the adapter is still waiting when the client disconnects.
    await writeFile(
      preload,
      `
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
const original = child.execFile;
const run = promisify(original);
child.execFile = Object.assign(original.bind(child), {
  [promisify.custom](file, args, options) {
    if (file !== '/usr/bin/diff') return run(file, args, options);
    return run(process.execPath, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 8000)",
      ${JSON.stringify(ready)}
    ], { ...options, timeout: 8000 });
  },
});
syncBuiltinESMExports();
`,
    );
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          '--import',
          fileURLToPath(new URL('./fixtures/workspace-resources.mjs', import.meta.url)),
          '--import',
          preload,
          'src/workspace-mcp.js',
          directory,
        ],
        env: {
          AGENTLANE_STATE_DIR: root,
          AGENTLANE_WORKSPACE_FIXTURE_SAMPLES: join(root, 'resource-samples'),
        },
      }),
    );
    const pending = client
      .callTool({
        name: 'workspace_diff',
        arguments: { name: 'note' },
      })
      .then(
        () => false,
        () => true,
      );
    pid = await runningPid(ready);
    const samples = (await readFile(join(root, 'resource-samples'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert(samples.some((row) => row.sensor === 'free' && row.value === 1024 ** 3));
    await client.close();
    assert.equal(await pending, true);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    pid = undefined;
  } finally {
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});
