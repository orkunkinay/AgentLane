import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { createRig } from './benchmark/rig.mjs';
import { reservationOverlay } from './benchmark/reservation-overlay.mjs';

const rapidPause = process.argv.includes('--rapid-pause');
const durablePause = rapidPause && !process.argv.includes('--marker-only');
const source = await reservationOverlay(process.cwd(), {
  selective: true,
  queueInput: true,
  queueProbeMs: 350,
  durablePause,
});
let rig,
  peer,
  clicks = 0;
const site = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/saved') {
    clicks++;
    return res.end('Saved');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<button style="width:160px;height:80px" onclick="fetch(\'/saved\',{method:\'POST\'})">Save</button>',
  );
});
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + site.address().port;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: source,
    timeout: 15000,
    skipOpen: true,
  });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human2.goto(origin + '/human-two');
  await rig.call('open', { url: origin + '/agent' });
  await rig.ready();
  const database = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const inputRows = database.prepare("SELECT state FROM operations WHERE op='click'");
  const results = {};
  async function events() {
    try {
      return (await readFile(join(rig.bridgeState, 'reservations.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(JSON.parse);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  async function until(predicate, description) {
    const deadline = performance.now() + 2500;
    do {
      if (await predicate()) return;
      await delay(15);
    } while (performance.now() < deadline);
    throw Error('Missing ' + description);
  }
  const expectEvent = (offset, event) =>
    until(async () => (await events()).slice(offset).includes(event), event);
  const click = (frame) => rig.call('click', { frame, x: 50, y: 40 });
  async function startClick() {
    const { frame } = await rig.call('screenshot');
    const offset = (await events()).length;
    const started = performance.now();
    const result = click(frame).then(
      () => null,
      (error) => error,
    );
    await expectEvent(offset, 'inputQueued');
    return { frame, offset, started, result };
  }
  try {
    let pending = await startClick();
    assert.equal(inputRows.all().length, 0);
    assert.equal(clicks, 0);
    assert.equal(await pending.result, null);
    await expectEvent(pending.offset, 'inputAdmitted');
    await until(() => clicks === 1, 'independent save');
    results.admittedMs = performance.now() - pending.started;

    pending = await startClick();
    const pausedAt = performance.now();
    attentionControl('pause', rig.bridgeState);
    assert.equal((await pending.result)?.name, 'OPERATION_CANCELLED');
    await expectEvent(pending.offset, 'inputPaused');
    results.pauseMs = performance.now() - pausedAt;
    attentionControl('resume', rig.bridgeState);

    let expectedClicks = 1;
    if (rapidPause) {
      pending = await startClick();
      const brokerPid = Number(await readFile(rig.nativePidFile, 'utf8'));
      assert(Number.isSafeInteger(brokerPid) && brokerPid > 1 && brokerPid !== process.pid);
      process.kill(brokerPid, 'SIGSTOP');
      try {
        if (durablePause) {
          const writing = join(rig.bridgeState, 'fixture-pause-generation.new');
          await writeFile(writing, 'fixture-paused-once', { mode: 0o600 });
          await rename(writing, join(rig.bridgeState, 'fixture-pause-generation'));
        }
        attentionControl('pause', rig.bridgeState);
        attentionControl('resume', rig.bridgeState);
      } finally {
        process.kill(brokerPid, 'SIGCONT');
      }
      assert.equal(
        (await pending.result)?.name,
        'OPERATION_CANCELLED',
        'Queued input crossed a pause and resume',
      );
      assert.equal(clicks, 1);
      await expectEvent(pending.offset, 'inputPauseGeneration');
      const fresh = await startClick();
      assert.equal(await fresh.result, null);
      await until(() => clicks === 2, 'new save after resume');
      expectedClicks = 2;
      results.rapidPauseFenced = true;
    }

    pending = await startClick();
    await rig.worker.evaluate((frame) => {
      const lane = globalThis.benchLane;
      const owner = [...lane.sessions.values()].find((entry) => entry.frame === frame);
      lane.invalidate(owner.tabId);
    }, pending.frame);
    assert.equal((await pending.result)?.name, 'OBSERVATION_REQUIRED');
    await expectEvent(pending.offset, 'inputStale');

    peer = new Client({ name: 'queue-cancellation-fixture', version: '1' });
    await peer.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(source, 'src/mcp.js')],
        env: { AGENTLANE_STATE_DIR: rig.bridgeState },
      }),
    );
    assert(
      !(await peer.callTool({ name: 'lane_open', arguments: { url: origin + '/peer' } })).isError,
    );
    const shot = await peer.callTool({ name: 'lane_screenshot', arguments: {} });
    assert(!shot.isError, shot.content[0].text);
    const { frame } = JSON.parse(shot.content[1].text);
    const controller = new AbortController();
    const offset = (await events()).length;
    const cancelled = peer
      .callTool({ name: 'lane_click', arguments: { frame, x: 50, y: 40 } }, undefined, {
        signal: controller.signal,
      })
      .then(
        () => null,
        (error) => error,
      );
    await expectEvent(offset, 'inputQueued');
    const cancelledAt = performance.now();
    controller.abort();
    assert(await cancelled);
    await expectEvent(offset, 'inputDisconnected');
    results.cancellationMs = performance.now() - cancelledAt;
    await delay(350);
    assert.equal(clicks, expectedClicks);
    assert.deepEqual(
      inputRows.all().map(({ state }) => state),
      Array(expectedClicks).fill('COMPLETED'),
    );
    console.log(JSON.stringify({ ...results, clicks, events: await events() }));
  } finally {
    database.close();
  }
} finally {
  await peer?.close();
  await rig?.close();
  await rm(source, { recursive: true, force: true });
  await new Promise((done) => site.close(done));
}
