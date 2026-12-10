import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const baseline = process.env.AGENTLANE_BENCH_BASELINE;
assert(
  baseline,
  'Set AGENTLANE_BENCH_BASELINE to a disposable baseline checkout with dependencies.',
);
const candidate = process.env.AGENTLANE_BENCH_CANDIDATE ?? resolve(import.meta.dirname, '..');
const agentsPerBatch = process.argv.includes('--parallel') ? 4 : 1;
const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<title>Companion latency fixture</title><input value="human draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
let journal;

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_BENCH_BROWSER ?? candidate,
    skipOpen: true,
    timeout: 10000,
  });
  const config = join(rig.bridgeState, 'companion-runtime.json');
  await writeFile(config, JSON.stringify({ browser: { companions: true } }), { mode: 0o600 });
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const status = lane.status.bind(lane);
    globalThis.companionReads = 0;
    lane.status = (...args) => {
      globalThis.companionReads++;
      return status(...args);
    };
  });
  const samples = { baseline: [], candidate: [] };
  const journalBatches = { baseline: [], candidate: [] };
  journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const lastReceipt = journal.prepare('SELECT coalesce(max(rowid), 0) AS id FROM operations');
  const countReceipts = journal.prepare(
    'SELECT op, state, count(*) AS count FROM operations WHERE rowid > ? GROUP BY op, state',
  );
  for (const variant of ['baseline', 'candidate', 'candidate', 'baseline']) {
    const runtimes = [];
    try {
      for (let agent = 0; agent < agentsPerBatch; agent++) {
        const runtime = new Client({ name: 'companion-latency-fixture', version: '1' });
        runtimes.push(runtime);
        await runtime.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [
              join(variant === 'baseline' ? baseline : candidate, 'src/runtime-mcp.js'),
              config,
            ],
            env: { AGENTLANE_STATE_DIR: rig.bridgeState },
          }),
        );
      }
      async function execute(runtime, intent, args, target) {
        const response = await runtime.callTool({
          name: 'runtime_execute',
          arguments: { adapter: 'browser', intent, arguments: args, target },
        });
        assert(!response.isError, response.content[0]?.text);
        return response;
      }
      await Promise.all(
        runtimes.map((runtime) => execute(runtime, 'open', { url: origin + '/agent' })),
      );
      for (let trial = 0; trial <= 10; trial++) {
        const before = await rig.worker.evaluate(() => globalThis.companionReads);
        const receipt = lastReceipt.get().id;
        const launched = await Promise.all(
          runtimes.map(async (runtime) => {
            const started = performance.now();
            const reply = await runtime.callTool({
              name: 'runtime_browser_open_companion',
              arguments: { url: origin + '/child' },
            });
            const durationMs = performance.now() - started;
            const target = reply.isError ? null : JSON.parse(reply.content[0].text);
            if (target) assert(target.id && target.surfaceId);
            return {
              runtime,
              durationMs,
              target,
              code: reply.isError ? (reply.structuredContent?.code ?? 'UNCLASSIFIED') : null,
            };
          }),
        );
        const reads = (await rig.worker.evaluate(() => globalThis.companionReads)) - before;
        if (trial > 0) {
          samples[variant].push(
            ...launched.map(({ durationMs, code }) => ({
              durationMs,
              code,
              ...(agentsPerBatch === 1 ? { reads } : {}),
            })),
          );
          journalBatches[variant].push({ reads, receipts: countReceipts.all(receipt) });
        }
        const opened = launched.filter(({ target }) => target);
        assert.equal(new Set(opened.map(({ target }) => target.surfaceId)).size, opened.length);
        await Promise.all(
          opened.map(({ runtime, target }) => execute(runtime, 'close', {}, target.id)),
        );
      }
      await Promise.all(runtimes.map((runtime) => execute(runtime, 'close', {})));
    } finally {
      await Promise.allSettled(runtimes.map((runtime) => runtime.close()));
    }
  }
  assert.equal(await rig.human.locator('input').inputValue(), 'human draft');
  console.log(
    JSON.stringify(
      { browser: rig.metadata.browserVersion.product, agentsPerBatch, samples, journalBatches },
      null,
      2,
    ),
  );
} finally {
  journal?.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
