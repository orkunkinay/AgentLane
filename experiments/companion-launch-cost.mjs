import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const baseline = process.env.AGENTLANE_BENCH_BASELINE;
assert(
  baseline,
  'Set AGENTLANE_BENCH_BASELINE to a disposable baseline checkout with dependencies.',
);
const candidate = process.env.AGENTLANE_BENCH_CANDIDATE ?? resolve(import.meta.dirname, '..');
const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<title>Companion latency fixture</title><input value="human draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;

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
  for (const variant of ['baseline', 'candidate', 'candidate', 'baseline']) {
    const runtime = new Client({ name: 'companion-latency-fixture', version: '1' });
    try {
      await runtime.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(variant === 'baseline' ? baseline : candidate, 'src/runtime-mcp.js'), config],
          env: { AGENTLANE_STATE_DIR: rig.bridgeState },
        }),
      );
      async function call(name, args) {
        const response = await runtime.callTool({ name, arguments: args });
        assert(!response.isError, response.content[0]?.text);
        return response;
      }
      const execute = (intent, args, target) =>
        call('runtime_execute', { adapter: 'browser', intent, arguments: args, target });
      await execute('open', { url: origin + '/agent' });
      for (let trial = 0; trial <= 10; trial++) {
        const before = await rig.worker.evaluate(() => globalThis.companionReads);
        const started = performance.now();
        const reply = await call('runtime_browser_open_companion', { url: origin + '/child' });
        const durationMs = performance.now() - started;
        const { id, surfaceId } = JSON.parse(reply.content[0].text);
        assert(id && surfaceId);
        const reads = (await rig.worker.evaluate(() => globalThis.companionReads)) - before;
        if (trial > 0) samples[variant].push({ durationMs, reads });
        await execute('close', {}, id);
      }
      await execute('close', {});
    } finally {
      await runtime.close();
    }
  }
  assert.equal(await rig.human.locator('input').inputValue(), 'human draft');
  console.log(JSON.stringify({ browser: rig.metadata.browserVersion.product, samples }, null, 2));
} finally {
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
