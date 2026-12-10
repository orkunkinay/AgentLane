import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { ControlRegistry } from '../src/control-registry.js';

const baseline = process.env.AGENTLANE_BENCH_BASELINE;
assert(
  baseline,
  'Set AGENTLANE_BENCH_BASELINE to a disposable baseline checkout with dependencies.',
);
const candidate = process.env.AGENTLANE_BENCH_CANDIDATE ?? resolve(import.meta.dirname, '..');
const agentsPerBatch = process.argv.includes('--parallel') ? 4 : 1;
const slotsOption = process.argv.find((arg) => arg.startsWith('--child-slots='));
const childSlots = slotsOption ? Number(slotsOption.slice('--child-slots='.length)) : null;
assert(childSlots === null || ([2, 4].includes(childSlots) && agentsPerBatch === 4));
const verifyHistory = process.argv.includes('--verify-capacity-history');
assert(!verifyHistory || childSlots === 2, 'Capacity history requires --child-slots=2.');
const visits = new Map();
const expectedVisits = new Map();
const server = createServer((request, response) => {
  if (request.url.startsWith('/child/')) {
    visits.set(request.url, (visits.get(request.url) ?? 0) + 1);
    server.emit('visit');
  }
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end('<title>Companion latency fixture</title><input value="human draft">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
let journal;
let registry;

async function holdOrdinarySlot(residents) {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  residents.push(socket);
  socket.on('error', () => {});
  const signal = AbortSignal.timeout(3000);
  await once(socket, 'connect', { signal });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const reply = once(lines, 'line', { signal });
  socket.write(JSON.stringify({ id: 'resident', op: 'status' }) + '\n');
  assert.equal(JSON.parse((await reply)[0]).result?.surface, null);
  lines.close();
}

async function witnessVisits(opened) {
  const signal = AbortSignal.timeout(5000);
  while (opened.some(({ path }) => !visits.has(path))) await once(server, 'visit', { signal });
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_BENCH_BROWSER ?? candidate,
    skipOpen: true,
    timeout: 10000,
  });
  const config = join(rig.bridgeState, 'companion-runtime.json');
  const control = verifyHistory ? join(rig.bridgeState, 'fixture-control') : undefined;
  if (control) registry = new ControlRegistry(control, true);
  await writeFile(config, JSON.stringify({ browser: { companions: true }, control }), {
    mode: 0o600,
  });
  const lastAction = registry?.db.prepare('SELECT coalesce(max(id), 0) AS id FROM action');
  const countOutcomes = registry?.db.prepare(
    "SELECT outcome, count(*) AS count FROM action WHERE id > ? AND intent = 'companion' GROUP BY outcome ORDER BY outcome",
  );
  const callerOutcomes = registry?.db.prepare(
    "SELECT outcome FROM action WHERE id > ? AND intent = 'companion' AND agent = ?",
  );
  const selection = () =>
    rig.worker.evaluate(async (windowId) => {
      const [tab] = await chrome.tabs.query({ active: true, windowId });
      return tab?.id;
    }, rig.metadata.humanWindow);
  const humanTab = await selection();
  assert(Number.isInteger(humanTab));
  await rig.human.locator('input').fill('edited human draft');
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
  for (const [block, variant] of ['baseline', 'candidate', 'candidate', 'baseline'].entries()) {
    const runtimes = [];
    const identities = [];
    const residents = [];
    let lostResidents = 0;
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
        if (registry) {
          const created = registry
            .list()
            .filter(({ id, control }) => control === 'enabled' && !identities.includes(id));
          assert.equal(created.length, 1);
          identities.push(created[0].id);
        }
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
      if (childSlots !== null) {
        const residentCount = 64 - agentsPerBatch - childSlots;
        for (let resident = 0; resident < residentCount; resident++) {
          await holdOrdinarySlot(residents);
          residents.at(-1).once('close', () => lostResidents++);
        }
      }
      for (let trial = 0; trial <= 10; trial++) {
        const before = await rig.worker.evaluate(() => globalThis.companionReads);
        const receipt = lastReceipt.get().id;
        const action = lastAction?.get().id;
        const launched = await Promise.all(
          runtimes.map(async (runtime, agent) => {
            const path = `/child/${block}/${trial}/${agent}`;
            const started = performance.now();
            const reply = await runtime.callTool({
              name: 'runtime_browser_open_companion',
              arguments: { url: origin + path },
            });
            const durationMs = performance.now() - started;
            const target = reply.isError ? null : JSON.parse(reply.content[0].text);
            if (target) assert(target.id && target.surfaceId);
            return {
              runtime,
              path,
              durationMs,
              target,
              code: reply.isError ? (reply.structuredContent?.code ?? 'UNCLASSIFIED') : null,
              retrySafe: reply.structuredContent?.retrySafe === true,
              mayHaveExecuted: reply.structuredContent?.mayHaveExecuted === true,
            };
          }),
        );
        const reads = (await rig.worker.evaluate(() => globalThis.companionReads)) - before;
        const opened = launched.filter(({ target }) => target);
        const receipts = countReceipts.all(receipt);
        const outcomes = countOutcomes?.all(action).map(({ outcome, count }) => [outcome, count]);
        assert.equal(new Set(opened.map(({ target }) => target.surfaceId)).size, opened.length);
        await witnessVisits(opened);
        await Promise.all(
          opened.map(({ runtime, target }) => execute(runtime, 'close', {}, target.id)),
        );
        if (childSlots !== null) {
          assert.equal(lostResidents, 0);
          assert.equal(opened.length, childSlots, JSON.stringify(launched.map(({ code }) => code)));
          assert.equal(
            receipts.find(({ op, state }) => op === 'open' && state === 'COMPLETED')?.count,
            childSlots,
          );
          for (const launch of launched.filter(({ target }) => !target)) {
            assert.equal(launch.code, 'BROWSER_BROKER_CAPACITY');
            assert(launch.retrySafe && !launch.mayHaveExecuted);
          }
        }
        if (verifyHistory) {
          assert.deepEqual(outcomes, [
            ['acknowledged', childSlots],
            ['resource refusal', agentsPerBatch - childSlots],
          ]);
          for (const [agent, { target }] of launched.entries()) {
            const recorded = callerOutcomes
              .all(action, identities[agent])
              .map(({ outcome }) => outcome);
            assert.deepEqual(recorded, [target ? 'acknowledged' : 'resource refusal']);
          }
        }
        for (const { path, target, retrySafe } of launched) {
          if (target || retrySafe) expectedVisits.set(path, target ? 1 : 0);
        }
        if (trial > 0) {
          samples[variant].push(
            ...launched.map(({ durationMs, code, path, retrySafe, mayHaveExecuted }) => ({
              durationMs,
              code,
              visits: visits.get(path) ?? 0,
              retrySafe,
              mayHaveExecuted,
              ...(agentsPerBatch === 1 ? { reads } : {}),
            })),
          );
          journalBatches[variant].push({ reads, receipts, ...(outcomes ? { outcomes } : {}) });
        }
      }
      await Promise.all(runtimes.map((runtime) => execute(runtime, 'close', {})));
    } finally {
      await Promise.all(
        residents.map(async (socket) => {
          if (socket.closed) return;
          const closed = once(socket, 'close');
          socket.destroy();
          await closed;
        }),
      );
      await Promise.allSettled(runtimes.map((runtime) => runtime.close()));
    }
  }
  for (const [path, count] of expectedVisits) assert.equal(visits.get(path) ?? 0, count, path);
  assert.equal(await rig.human.locator('input').inputValue(), 'edited human draft');
  assert.equal(await selection(), humanTab);
  console.log(
    JSON.stringify(
      {
        browser: rig.metadata.browserVersion.product,
        agentsPerBatch,
        childSlots,
        humanDraftPreserved: true,
        tabSelectionPreserved: true,
        samples,
        journalBatches,
      },
      null,
      2,
    ),
  );
} finally {
  registry?.close();
  journal?.close();
  await rig?.close();
  await new Promise((resolve) => server.close(resolve));
}
