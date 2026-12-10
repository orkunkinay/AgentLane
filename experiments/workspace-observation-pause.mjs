import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { Workspace } from '../src/workspace.js';

const root = await mkdtemp(join(tmpdir(), 'al-readonly-pause-'));
const directory = join(root, 'work');
const preload = join(root, 'witness-observation.mjs');
const memory = join(root, 'memory-pressure');
const waiting = join(root, 'waiting');
const hold = join(root, 'hold-result');
const rendered = join(root, 'rendered');
const trace = join(root, 'trace');
const workspace = new Workspace(directory, [
  { name: 'note.ts', body: 'export const answer = 1;\n' },
]);
const client = new Client({ name: 'workspace-observation-fixture', version: '1' });

function pauseCycle() {
  assert.equal(attentionControl('pause', root), true);
  assert.equal(attentionControl('resume', root), false);
}
async function until(path) {
  const end = performance.now() + 4500;
  while (!existsSync(path) && performance.now() < end) await delay(10);
  assert(existsSync(path), 'Workspace observer did not reach the controlled boundary.');
}
const calls = async () =>
  (await readFile(trace, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
const call = (tool, arguments_) => client.callTool({ name: tool, arguments: arguments_ });

try {
  workspace.edit('note.ts', 1, 'export const answer = 2;\n');
  await writeFile(
    preload,
    `
import child from 'node:child_process';
import { existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { AttentionFirewall } from ${JSON.stringify(import.meta.resolve('../src/attention-firewall.js'))};
const requireBudget = AttentionFirewall.prototype.require;
AttentionFirewall.prototype.require = function (operation, ...args) {
  if (!['workspace_diff','workspace_language'].includes(operation) || !existsSync(${JSON.stringify(memory)}))
    return requireBudget.call(this, operation, ...args);
  const free = this.free;
  this.free = () => 0;
  try {
    return requireBudget.call(this, operation, ...args);
  } catch (error) {
    if (error.details?.code === 'RESOURCE_BUSY') writeFileSync(${JSON.stringify(waiting)}, '');
    throw error;
  } finally {
    this.free = free;
  }
};
const original = child.execFile;
const run = promisify(original);
child.execFile = Object.assign(original.bind(child), {
  [promisify.custom](command, args, options) {
    const result = run(command, args, options);
    if (command !== '/usr/bin/diff' && !args.some((arg) => arg.endsWith('staged-language-worker.js')))
      return result;
    const pending = result.finally(async () => {
      appendFileSync(${JSON.stringify(trace)}, 'observation\\n');
      if (!existsSync(${JSON.stringify(hold)})) return;
      writeFileSync(${JSON.stringify(rendered)}, '');
      const deadline = performance.now() + 4000;
      while (existsSync(${JSON.stringify(hold)})) {
        if (performance.now() >= deadline) throw Error('Observation fixture did not release.');
        await delay(5);
      }
    });
    return Object.assign(pending, { child: result.child });
  },
});
syncBuiltinESMExports();
`,
    { mode: 0o600 },
  );

  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, 'src/workspace-mcp.js', directory],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const toolNames = new Set((await client.listTools()).tools.map(({ name }) => name));
  const observations = [
    ['workspace_diff', { name: 'note.ts' }],
    ['workspace_language', { name: 'note.ts', action: 'symbols' }],
  ].filter(([name]) => toolNames.has(name));
  const results = [];
  for (const [name, args] of observations) {
    const initial = await calls();
    await rm(waiting, { force: true });
    await writeFile(memory, '');
    const pending = call(name, args);
    await until(waiting);
    pauseCycle();
    const resumedAt = performance.now();
    await rm(memory);
    const stale = await pending;
    const waitResponseMs = performance.now() - resumedAt;
    const staleDispatches = (await calls()) - initial;
    const fresh = await call(name, args);
    assert(!fresh.isError, fresh.content[0].text);
    assert.equal((await calls()) - initial, staleDispatches + 1);

    await rm(rendered, { force: true });
    await writeFile(hold, '');
    const running = call(name, args);
    await until(rendered);
    const readStarted = performance.now();
    let releaseTime;
    const releaseResult = delay(350).then(async () => {
      pauseCycle();
      releaseTime = performance.now();
      await rm(hold);
    });
    const [otherTool, otherArgs] = observations.find(([tool]) => tool !== name) ?? [name, args];
    const competing = call(otherTool, otherArgs);
    const read = await call('workspace_read', { name: 'note.ts' });
    const readDuringHelper = releaseTime === undefined;
    const readMs = performance.now() - readStarted;
    assert.equal(JSON.parse(read.content[0].text).version, 2);
    const busy = await competing;
    assert.equal(busy.structuredContent?.code, 'RESOURCE_BUSY');
    assert.equal(busy.structuredContent?.retrySafe, true);
    assert.equal((await calls()) - initial, staleDispatches + 2);
    const late = await running;
    await releaseResult;
    const result = {
      tool: name,
      waitingCode: stale.structuredContent?.code,
      waitingAccepted: !stale.isError,
      staleDispatches,
      waitResponseMs,
      dispatchedBeforePause: true,
      readDuringHelper,
      readMs,
      lateAccepted: !late.isError,
      lateCode: late.structuredContent?.code,
      lateResponseMs: performance.now() - releaseTime,
      competingCode: busy.structuredContent.code,
    };
    console.log(JSON.stringify(result));
    results.push(result);
  }
  for (const result of results) {
    assert.equal(result.waitingCode, 'OPERATION_CANCELLED');
    assert.equal(result.staleDispatches, 0);
    assert.equal(result.readDuringHelper, true);
    assert.equal(result.lateCode, 'OPERATION_CANCELLED');
  }
  attentionControl('pause', root);
  assert(!(await call('workspace_read', { name: 'note.ts' })).isError);
} finally {
  await rm(hold, { force: true });
  await client.close();
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
