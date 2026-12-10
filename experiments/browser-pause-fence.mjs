import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { createRig } from './benchmark/rig.mjs';

let rig,
  peer,
  journal,
  writes = 0;
const fixture = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/save') {
    writes++;
    return res.end('Saved');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<button style="width:160px;height:80px" onclick="fetch(\'/save\',{method:\'POST\'})">Save</button>',
  );
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;
try {
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 10000 });
  await rig.human2.goto(new URL('setup.html', rig.worker.url()).href);
  await rig.human2.locator('#origins').fill(origin);
  await rig.human2.locator('#consent').check();
  await rig.human2.locator('#prepare').click();
  await rig.human2.getByRole('button', { name: 'Websites saved', exact: true }).waitFor();
  await rig.human2.goto(origin + '/human-two');

  // Witness a real request written to the disposable broker's socket, without saving its payload.
  const witnessed = join(rig.bridgeState, 'click-on-wire');
  const armQueue = join(rig.bridgeState, 'witness-next-observation');
  const queued = join(rig.bridgeState, 'observation-queued');
  const preload = join(rig.bridgeState, 'wire-witness.mjs');
  await writeFile(
    preload,
    `
    import net from 'node:net';
    import {existsSync, writeFileSync} from 'node:fs';
    import {McpServer} from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
    const write = net.Socket.prototype.write;
    net.Socket.prototype.write = function (chunk, ...args) {
      const result = write.call(this, chunk, ...args);
      if (typeof chunk === 'string' && chunk.startsWith('{')) {
        let request;
        try { request = JSON.parse(chunk); } catch {}
        if (request?.op === 'click' && request.protocol === 2)
          writeFileSync(${JSON.stringify(witnessed)}, '');
      }
      return result;
    };
    const registerTool = McpServer.prototype.registerTool;
    McpServer.prototype.registerTool = function (name, config, handler) {
      if (name !== 'lane_screenshot') return registerTool.call(this, name, config, handler);
      return registerTool.call(this, name, config, (...args) => {
        const result = handler(...args);
        if (existsSync(${JSON.stringify(armQueue)}))
          writeFileSync(${JSON.stringify(queued)}, '');
        return result;
      });
    };
  `,
    { mode: 0o600 },
  );
  peer = new Client({ name: 'pause-wire-fixture', version: '1' });
  await peer.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, resolve('src/mcp.js')],
      env: { AGENTLANE_STATE_DIR: rig.bridgeState },
    }),
  );
  const call = (op, args = {}) => peer.callTool({ name: 'lane_' + op, arguments: args });
  const shot = async () => {
    const result = await call('screenshot');
    assert(!result.isError, result.content[0].text);
    return JSON.parse(result.content[1].text).frame;
  };
  const click = (frame) => call('click', { frame, x: 50, y: 40 });
  async function until(predicate) {
    const deadline = performance.now() + 3500;
    while (!(await predicate()) && performance.now() < deadline) await delay(10);
    assert(await predicate());
  }
  assert(!(await call('open', { url: origin + '/agent' })).isError);
  await rig.ready();
  const old = await shot();
  const nativePid = Number(await readFile(rig.nativePidFile, 'utf8'));
  assert(Number.isSafeInteger(nativePid) && nativePid > 1 && nativePid !== process.pid);
  let waiting, resumedAt;
  process.kill(nativePid, 'SIGSTOP');
  try {
    waiting = click(old);
    // The witness is outside the suspended process, after the local socket write.
    await until(() => stat(witnessed).catch(() => null));
    attentionControl('pause', rig.bridgeState);
    attentionControl('resume', rig.bridgeState);
    resumedAt = performance.now();
  } finally {
    process.kill(nativePid, 'SIGCONT');
  }
  const refused = await waiting;
  const refusedMs = performance.now() - resumedAt;
  assert.equal(refused.structuredContent?.code, 'OPERATION_CANCELLED');
  assert.equal(refused.structuredContent?.mayHaveExecuted, false);
  assert.equal(writes, 0);
  journal = new DatabaseSync(join(rig.bridgeState, 'operations.sqlite'), { readOnly: true });
  const receipts = journal.prepare("SELECT state FROM operations WHERE op='click'");
  assert.deepEqual(receipts.all(), []);

  assert(!(await click(await shot())).isError);
  await until(() => writes === 1);
  assert.deepEqual(
    receipts.all().map(({ state }) => state),
    ['COMPLETED'],
  );
  const frame = await shot();
  await rig.worker.evaluate(() => {
    const lane = globalThis.benchLane;
    const run = lane.run.bind(lane);
    lane.run = async (message) => {
      if (message.op !== 'click') return run(message);
      lane.run = run;
      const acknowledgement = await run(message);
      await new Promise((release) => {
        globalThis.releasePausedClickReceipt = release;
      });
      return acknowledgement;
    };
  });
  const inFlight = click(frame);
  await until(() => writes === 2);
  await until(() => rig.worker.evaluate(() => Boolean(globalThis.releasePausedClickReceipt)));
  const reads = journal.prepare("SELECT COUNT(*) AS count FROM operations WHERE op='screenshot'");
  const before = reads.get().count;
  await writeFile(armQueue, '');
  const pendingRead = call('screenshot');
  let queuedResumeAt;
  try {
    await until(() => stat(queued).catch(() => null));
    attentionControl('pause', rig.bridgeState);
    attentionControl('resume', rig.bridgeState);
    queuedResumeAt = performance.now();
  } finally {
    await rig.worker.evaluate(() => globalThis.releasePausedClickReceipt());
  }
  assert(!(await inFlight).isError);
  const refusedRead = await pendingRead;
  const queuedRefusedMs = performance.now() - queuedResumeAt;
  assert.equal(refusedRead.structuredContent?.code, 'OPERATION_CANCELLED');
  assert.equal(refusedRead.structuredContent?.mayHaveExecuted, false);
  assert.equal(reads.get().count, before);
  assert.deepEqual(
    receipts.all().map(({ state }) => state),
    ['COMPLETED', 'COMPLETED'],
  );
  console.log(
    JSON.stringify({
      refusedMs,
      staleClickWrites: 0,
      freshClickWrites: 1,
      freshReceipt: 'COMPLETED',
      queuedRefusedMs,
      inFlightWritePreserved: writes === 2,
    }),
  );
} finally {
  journal?.close();
  await peer?.close();
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
