// Verify a third-party Mac application's semantic path with a fixed synthetic model.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const run = promisify(execFile),
  dir = await mkdtemp(join(tmpdir(), 'lane-model-'));
const model = join(dir, 'human.mzn'),
  stage = join(dir, 'stage'),
  review = join(dir, 'review.mzn');
const client = new Client({ name: 'native-document-trial', version: '1' });
try {
  const original = 'var 1..4: x; constraint x = 2; solve satisfy; output [show(x)];';
  await writeFile(model, original);
  await run(process.execPath, ['scripts/workspace.mjs', 'init', stage, model]);
  const cfg = join(dir, 'config.json');
  await writeFile(cfg, JSON.stringify({ workspace: stage }));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/runtime-mcp.js', cfg],
      env: { AGENTLANE_STATE_DIR: dir },
    }),
  );
  const edited = await client.callTool({
    name: 'runtime_execute',
    arguments: {
      adapter: 'workspace',
      intent: 'edit',
      arguments: { name: 'human.mzn', version: 1, body: original.replace('x = 2', 'x = 3') },
    },
  });
  assert.ok(!edited.isError, edited.content[0]?.text);
  await run(process.execPath, [
    'scripts/workspace.mjs',
    'export-new',
    stage,
    'human.mzn',
    '2',
    review,
  ]);
  const engine = '/Applications/MiniZincIDE.app/Contents/Resources/minizinc';
  for (const [path, expected] of [
    [model, '2'],
    [review, '3'],
  ]) {
    const { stdout } = await run(engine, ['--solver', 'gecode', path], {
      cwd: dir,
      timeout: 8000,
      maxBuffer: 65536,
    });
    assert.equal(stdout.split('\n')[0], expected);
  }
  assert.equal(await readFile(model, 'utf8'), original);
  console.log(
    'Native MiniZinc solved original and separately exported versions with distinct expected results.',
  );
} finally {
  await client.close();
  await rm(dir, { recursive: true, force: true });
}
