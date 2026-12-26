// A handback wait must not silently reclaim the connection after explicit release.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createRig } from './benchmark/rig.mjs';

const server = createServer((_, res) =>
  res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Waiting for review</h1>'),
);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const stall = process.argv.includes('--stall-poll');
let rig;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 15000,
    sourceRoot: process.env.AGENTLANE_BENCH_SOURCE,
  });
  const page = await rig.ready();
  const receipt = await rig.call('open', { action: 'handoff', reason: 'manual_review' });
  await rig.worker.evaluate((stall) => {
    const lane = globalThis.benchLane;
    const status = lane.status.bind(lane);
    globalThis.statusCount = 0;
    lane.status = async (...args) => {
      globalThis.statusCount++;
      if (stall && globalThis.statusCount === 1) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            globalThis.pollWatchdog = true;
            resolve();
          }, 4000);
          globalThis.resumePoll = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      return status(...args);
    };
  }, stall);
  const count = () => rig.worker.evaluate(() => globalThis.statusCount);
  const wait = (waitSeconds = 1) =>
    rig.call('open', {
      action: 'wait',
      surfaceId: receipt.id,
      interventionId: receipt.intervention.id,
      waitSeconds,
    });
  const pending = wait(stall ? 10 : 1).then(
    (r) => r.state,
    (e) => e.name,
  );
  for (let i = 0; i < 100 && !(await count()); i++) await delay(10);
  assert.ok(await count(), 'Wait never reached the extension');
  const release = () => rig.call('open', { action: 'release' });
  const start = performance.now();
  assert.equal((await release()).released, true);
  const before = await count();
  const outcome = await pending;
  const settleMs = Math.round(performance.now() - start);
  if (stall) {
    const watchdog = await rig.worker.evaluate(() => {
      globalThis.resumePoll();
      return Boolean(globalThis.pollWatchdog);
    });
    console.log(JSON.stringify({ settleMs, watchdog, outcome }));
    assert.equal(watchdog, false, 'Release waited for the stalled status reply');
  }
  const extraReads = (await count()) - before;
  const reacquired = (await release()).released;
  console.log(JSON.stringify({ outcome, settleMs, extraReads, reacquired }));
  assert.equal(reacquired, false);
  assert.equal(extraReads, 0);
  assert.equal(outcome, 'OPERATION_CANCELLED');

  const status = await rig.call('open', { action: 'status' });
  assert.equal(status.surface.id, receipt.id);
  assert.equal(status.surface.control, 'HUMAN_CONTROL');
  assert.equal(status.recoveryRequired, true);
  // A temporary Chrome lookup error is not evidence the request ended.
  await rig.worker.evaluate(() => {
    const { api } = globalThis.benchLane;
    const get = api.tabs.get;
    api.tabs.get = async () => {
      api.tabs.get = get;
      throw Error('Temporary tab lookup failure');
    };
  });
  const afterLookupFailure = await wait();
  console.log(JSON.stringify({ afterLookupFailure: afterLookupFailure.state }));
  assert.equal(afterLookupFailure.state, 'waiting');
  await rig.worker.evaluate(() => {
    const { api } = globalThis.benchLane;
    const get = api.windows.get;
    globalThis.restoreWindowLookup = () => {
      api.windows.get = get;
    };
    api.windows.get = async () => {
      throw Error('Sustained window lookup failure');
    };
  });
  await assert.rejects(wait(), { name: 'RESOURCE_BUSY' });
  await rig.worker.evaluate(async () => {
    globalThis.restoreWindowLookup();
    const lane = globalThis.benchLane;
    const [session] = lane.sessions.keys();
    await lane.resume(session);
  });
  assert.equal((await wait()).state, 'returned');
  const resumed = await rig.call('open', { action: 'resume' });
  assert.equal(resumed.id, receipt.id);
  assert.equal(await rig.ready(), page);
  assert.ok((await rig.call('screenshot')).frame);
  await rig.call('close');
} finally {
  await rig?.close();
  server.close();
}
