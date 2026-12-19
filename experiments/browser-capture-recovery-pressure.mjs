import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createSessionKey } from '../src/session-key.js';
import { createRig } from './benchmark/rig.mjs';
import { sampleResources } from './benchmark/resources.mjs';
import { createTimedRecoverySource } from './benchmark/recovery-timing.mjs';
import { boundSocketDelay, calibrateSocketClock } from './benchmark/socket-clock.mjs';

const sourceRoot = process.env.AGENTLANE_TEST_SOURCE;
const clientSource = process.env.AGENTLANE_TEST_CLIENT_SOURCE ?? sourceRoot;
const probeSettling = process.argv.includes('--hold-settle');
const probeTakeover = process.argv.includes('--take-queued');
const fullBroker = process.argv.includes('--full-broker');
const traceRecovery = process.argv.includes('--trace-recovery');
const traceAdmission = !process.argv.includes('--no-admission-trace');
const sampleProcesses = !process.argv.includes('--no-resource-sampling');
const densePixels = process.argv.includes('--dense-pixels');
const clients = [];
const residents = [];
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  const label = request.url.match(/^\/capture-(\d{1,2})$/)?.[1] ?? 'inspection';
  const art =
    densePixels && label !== 'inspection'
      ? `<canvas width="500" height="340"></canvas><script>
       const canvas = document.querySelector('canvas');
       const context = canvas.getContext('2d');
       const image = context.createImageData(canvas.width, canvas.height);
       let state = ${Number(label) + 2026};
       for (let i = 0; i < image.data.length; i += 4) {
         state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
         image.data[i] = state & 255;
         image.data[i + 1] = (state >>> 8) & 255;
         image.data[i + 2] = (state >>> 16) & 255;
         image.data[i + 3] = 255;
       }
       context.putImageData(image, 0, 0);
       </script>`
      : '';
  response.end(
    `<title>Capture fixture</title><input aria-label="Draft"><main>Surface ${label}</main>${art}`,
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig, timingSource;

async function connect(sessionFile) {
  const client = new Client({ name: 'capture-pressure-fixture', version: '1' });
  clients.push(client);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(timingSource ?? clientSource ?? '.', 'src/mcp.js')],
    env: {
      AGENTLANE_STATE_DIR: rig.bridgeState,
      ...(sessionFile ? { AGENTLANE_SESSION_FILE: sessionFile } : {}),
    },
  });
  await client.connect(transport);
  return {
    client,
    pid: transport.pid,
    call: (tool, args = {}) => client.callTool({ name: `lane_${tool}`, arguments: args }),
  };
}

async function timed(call) {
  const start = performance.now();
  const reply = await call();
  return { reply, elapsedMs: performance.now() - start };
}

async function occupyOrdinarySlot() {
  const socket = net.createConnection(join(rig.bridgeState, 'browser.sock'));
  residents.push(socket);
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const ready = once(socket, 'connect', { signal: AbortSignal.timeout(2000) });
  socket.on('error', () => {});
  await ready;
  const reply = once(lines, 'line', { signal: AbortSignal.timeout(2000) });
  socket.write(JSON.stringify({ id: 'occupy', op: 'status' }) + '\n');
  assert.equal(JSON.parse((await reply)[0]).result?.surface, null);
}

async function holdCaptureSettling(surfaces) {
  await rig.worker.evaluate((ids) => {
    const lane = globalThis.benchLane;
    const owned = lane.owned.bind(lane);
    const gate = Promise.withResolvers();
    const reads = new Map();
    globalThis.releaseCaptureSettle = gate.resolve;
    globalThis.capturesWaitingToSettle = 0;
    lane.owned = async (session, ...args) => {
      const id = lane.sessions.get(session)?.surfaceId;
      if (ids.includes(id)) {
        reads.set(id, (reads.get(id) ?? 0) + 1);
        if (reads.get(id) === 2) {
          if (++globalThis.capturesWaitingToSettle === ids.length) lane.owned = owned;
          await gate.promise;
        }
      }
      return owned(session, ...args);
    };
  }, surfaces);
  return {
    wait: () =>
      rig.worker.evaluate(async (count) => {
        const deadline = performance.now() + 2000;
        while (globalThis.capturesWaitingToSettle < count) {
          if (performance.now() > deadline) throw Error('Held capture did not reach settling.');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }, surfaces.length),
    release: () => rig.worker.evaluate(() => globalThis.releaseCaptureSettle()),
  };
}

try {
  if (traceRecovery) {
    assert(
      !process.env.AGENTLANE_TEST_CLIENT_SOURCE,
      'The timing probe needs the same broker and client sources.',
    );
    timingSource = await mkdtemp(join(tmpdir(), 'al-recovery-timing-'));
    await createTimedRecoverySource(sourceRoot ?? process.cwd(), timingSource);
  }
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: timingSource ?? sourceRoot,
    skipOpen: true,
    timeout: 15000,
    resourceMode: 'conserve',
    traceAdmission,
  });
  await rig.human.locator('input').fill('synthetic human draft');
  const captures = [];
  for (let index = 0; index < 8; index++) {
    const capture = await connect();
    const opened = await capture.call('open', { url: `${origin}/capture-${index}` });
    assert(!opened.isError, opened.content[0]?.text);
    captures.push({ ...capture, surfaceId: opened.structuredContent.id });
  }
  const saved = [];
  for (let index = 0; index < (fullBroker ? 2 : 1); index++) {
    const key = join(rig.bridgeState, `recovering-owner-${index}.json`);
    await createSessionKey(key);
    const initial = await connect(key);
    const opened = await initial.call('open', { url: origin + '/recovery-' + index });
    assert(!opened.isError, opened.content[0]?.text);
    saved.push({ key, surfaceId: opened.structuredContent.id });
    await initial.client.close();
  }
  if (fullBroker) {
    for (let index = captures.length; index < 64; index++) await occupyOrdinarySlot();
  }
  const recovering = await Promise.all(
    saved.map(async ({ key, surfaceId }) => ({
      ...(await connect(key)),
      surfaceId,
      before: [],
      after: [],
    })),
  );
  const statusTimings = [];
  let droppedStatusTimings = 0;
  const readStatus = (phase = 'warmup') =>
    Promise.all(
      recovering.map(async (owner) => {
        const { reply, elapsedMs } = await timed(() => owner.call('open', { action: 'status' }));
        assert(!reply.isError, reply.content[0]?.text);
        assert.equal(reply.structuredContent?.surface?.id, owner.surfaceId);
        assert.equal(reply.structuredContent?.recoveryRequired, true);
        if (traceRecovery) {
          const generation = reply.structuredContent.coordination?.connectionGeneration;
          assert(generation, 'Missing broker generation in the timing trace.');
          owner.generation ??= generation;
          assert.equal(generation, owner.generation, 'Broker restarted during clock measurement.');
          const { socketClock, ...timing } =
            reply.structuredContent.coordination?.recoveryTiming ?? {};
          assert(
            ['browserWorkMs', 'socketMs', 'mcpQueueMs', 'mcpWorkMs'].every((stage) =>
              Number.isFinite(timing?.[stage]),
            ),
            'Missing recovery timing stages.',
          );
          if (phase === 'idle' && socketClock) owner.before.push(socketClock);
          if (phase === 'postload' && socketClock) owner.after.push(socketClock);
          if (statusTimings.length < 384)
            statusTimings.push({ owner, socketClock, row: { phase, elapsedMs, ...timing } });
          else droppedStatusTimings++;
        }
        return elapsedMs;
      }),
    );
  let refusedNewcomer = null;
  if (fullBroker) {
    await readStatus();
    const newcomer = await connect();
    refusedNewcomer = (await newcomer.call('open', { action: 'status' })).structuredContent?.code;
    assert.equal(refusedNewcomer, 'BROWSER_BROKER_CAPACITY');
    await newcomer.client.close();
  }
  const selected = () =>
    rig.worker.evaluate(async () =>
      (await chrome.tabs.query({ active: true })).map(({ id }) => id).sort(),
    );
  const before = await selected();
  let settlingProbe = null;
  if (probeSettling) {
    const [slow, available, next] = captures;
    const gate = await holdCaptureSettling([slow.surfaceId]);
    const first = slow.call('screenshot');
    try {
      await gate.wait();
      assert(!(await available.call('screenshot')).isError);
      const last = timed(() => next.call('screenshot'));
      const release = delay(650).then(gate.release);
      const [completed] = await Promise.all([last, release]);
      assert(!completed.reply.isError, completed.reply.content[0]?.text);
      settlingProbe = { holdMs: 650, nextCaptureMs: completed.elapsedMs };
    } finally {
      await gate.release();
      assert(!(await first).isError);
    }
  }
  let takeoverProbe = null;
  if (probeTakeover) {
    const [first, second, target] = captures;
    const setup = rig.human2;
    await setup.goto(new URL('setup.html', rig.worker.url()).href);
    const row = setup.locator('.session-row').filter({ hasText: target.surfaceId.slice(0, 8) });
    const take = row.getByRole('button', { name: 'Take control', exact: true });
    await take.waitFor();
    const gate = await holdCaptureSettling([first.surfaceId, second.surfaceId]);
    const held = Promise.all([first.call('screenshot'), second.call('screenshot')]);
    let queued;
    try {
      await gate.wait();
      queued = target.call('screenshot');
      await rig.worker.evaluate(async (surfaceId) => {
        const lane = globalThis.benchLane;
        const owner = [...lane.sessions.values()].find((s) => s.surfaceId === surfaceId);
        const deadline = performance.now() + 2000;
        while (!lane.captureFences?.has(owner) && lane.captureQueue.length < 1) {
          if (performance.now() > deadline) throw Error('The third capture did not queue.');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }, target.surfaceId);
      const started = performance.now();
      await take.click();
      const handBack = row.getByRole('button', { name: 'Hand back to agent', exact: true });
      await handBack.waitFor({ timeout: 3000 });
      takeoverProbe = { takeoverMs: performance.now() - started };
      await handBack.click();
      await take.waitFor();
    } finally {
      await gate.release();
      for (const shot of await held) assert(!shot.isError, shot.content[0]?.text);
    }
    const refused = await queued;
    assert.equal(refused.structuredContent?.code, 'OPERATION_CANCELLED');
    assert.equal(refused.structuredContent?.mayHaveExecuted, false);
    const fresh = await target.call('screenshot');
    assert(!fresh.isError, fresh.content[0]?.text);
    assert(JSON.parse(fresh.content[1].text).frame);
    takeoverProbe.queuedCaptureRefusedAfterHandback = true;
  }
  await readStatus();
  const idleReads = [];
  for (let index = 0; index < 5; index++) {
    idleReads.push(...(await readStatus('idle')));
    await delay(180);
  }

  const resources = [];
  const resourceRoots = {
    browserPid: rig.browserPid,
    mcpPids: [...captures, ...recovering].map(({ pid }) => pid),
  };
  const stopSamples = sampleProcesses
    ? sampleResources(resourceRoots, (sample) => resources.push(sample))
    : null;
  const harnessLoop = traceRecovery ? monitorEventLoopDelay({ resolution: 10 }) : null;
  harnessLoop?.enable();
  const started = performance.now();
  let active = captures.length;
  const loadedReads = [];
  let screenshotResults, workloadMs, resourceSampling;
  try {
    const workload = Promise.all(
      captures.map(async (owner) => {
        try {
          const samples = [];
          for (let index = 0; index < 8; index++) {
            const { reply, elapsedMs } = await timed(() => owner.call('screenshot'));
            if (!reply.isError) {
              assert.equal(reply.content[0]?.type, 'image');
              assert(JSON.parse(reply.content[1].text).frame);
            }
            samples.push({
              elapsedMs,
              ...(densePixels && !reply.isError
                ? { imageBase64Bytes: reply.content[0].data.length }
                : {}),
              code: reply.isError ? (reply.structuredContent?.code ?? 'UNCLASSIFIED') : null,
            });
          }
          return samples;
        } finally {
          active--;
        }
      }),
    );
    try {
      while (active) {
        loadedReads.push(...(await readStatus('loaded')));
        await delay(180);
      }
    } finally {
      screenshotResults = await workload;
    }
  } finally {
    workloadMs = performance.now() - started;
    harnessLoop?.disable();
    resourceSampling = stopSamples ? await stopSamples() : null;
  }
  const totalMs = performance.now() - started;
  let traced;
  if (traceRecovery) {
    for (let index = 0; index < 5; index++) await readStatus('postload');
    const calibrations = new Map(
      recovering.map((owner) => [owner, calibrateSocketClock(owner.before, owner.after)]),
    );
    traced = {
      statusTimings: statusTimings.map(({ owner, socketClock, row }) => ({
        ...row,
        socketDelay: boundSocketDelay(socketClock, calibrations.get(owner)),
      })),
      socketClockCalibration: recovering.map((owner) => {
        const range = calibrations.get(owner);
        return {
          beforeSamples: owner.before.length,
          afterSamples: owner.after.length,
          uncertaintyMs: range ? range.max - range.min : null,
        };
      }),
    };
  }
  const trace = rig.admissionTrace
    ? (await readFile(rig.admissionTrace, 'utf8')).trim().split('\n').map(JSON.parse)
    : [];
  const decisions = {};
  for (const event of trace.filter((row) => row.operation === 'screenshot'))
    decisions[event.decision] = (decisions[event.decision] ?? 0) + 1;
  assert.deepEqual(await selected(), before);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human draft');
  console.log(
    JSON.stringify({
      browser: rig.metadata.browserVersion.product,
      screenshotResults,
      loadedReads,
      ...(traceRecovery
        ? {
            ...traced,
            droppedStatusTimings,
            harnessLoopDelayMs: {
              p95: harnessLoop.percentile(95) / 1e6,
              max: harnessLoop.max / 1e6,
            },
          }
        : {}),
      idleReads,
      workloadMs,
      totalMs,
      decisions,
      traceAdmission,
      resources,
      resourceSampling,
      settlingProbe,
      takeoverProbe,
      densePixels,
      occupiedOrdinarySlots: fullBroker ? captures.length + residents.length : null,
      recoveringOwners: recovering.length,
      refusedNewcomer,
      humanDraftPreserved: true,
      tabSelectionPreserved: true,
    }),
  );
} finally {
  for (const socket of residents) socket.destroy();
  await Promise.allSettled(clients.map((client) => client.close()));
  await rig?.close();
  if (timingSource) await rm(timingSource, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
}
