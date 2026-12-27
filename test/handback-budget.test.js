import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

function requestsFrom(socket) {
  // Cancel and release can close the peer as a delayed reply leaves.
  // Readline forwards the input error only while its reader is open.
  const input = createInterface({ input: socket });
  const disconnected = (error) => {
    if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error;
    input.close();
  };
  input.on('error', disconnected);
  socket.on('error', disconnected);
  return input;
}

test('a late handback reply can lose its peer before or after the request reader closes', () => {
  for (const closed of [false, true]) {
    for (const code of ['EPIPE', 'ECONNRESET', 'EIO']) {
      const socket = new PassThrough();
      const input = requestsFrom(socket);
      let closes = 0;
      input.on('close', () => closes++);
      if (closed) input.close();
      const error = Object.assign(Error('Controlled reply failure'), { code });
      const fail = () => socket.emit('error', error);
      if (code === 'EIO') assert.throws(fail, (e) => e === error);
      else {
        assert.doesNotThrow(fail);
        assert.equal(closes, 1);
      }
      input.close();
      socket.destroy();
    }
  }
});

async function fixture(t, stall, journal = true) {
  const dir = await mkdtemp(join(tmpdir(), 'al-handback-'));
  const client = new Client({ name: 'wait-budget', version: '1' });
  const surfaceId = randomUUID(),
    interventionId = randomUUID();
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const trace = [];
  const server = createServer((socket) => {
    requestsFrom(socket).on('line', async (line) => {
      const { id, op } = JSON.parse(line);
      if (!trace.includes(op) && op === stall) {
        entered.resolve();
        trace.push(op);
        await resume.promise;
      } else trace.push(op);
      const result =
        op === '__hello'
          ? { protocol: 2, journal, collaboration: true, browserEnvironmentId: 'fixture' }
          : op === '__resume'
            ? { sessionId: 'owner', browserEnvironmentId: 'fixture' }
            : {
                surface: {
                  id: surfaceId,
                  control: 'AGENT_CONTROL',
                  intervention: { id: interventionId, state: 'RETURNED' },
                },
              };
      if (socket.writable && !socket.readableEnded)
        socket.write(JSON.stringify({ id, result }) + '\n');
    });
  });
  t.after(async () => {
    resume.resolve();
    await client.close();
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((done) => server.listen(join(dir, 'browser.sock'), done));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: dir },
      stderr: 'pipe',
    }),
  );
  const open = (args, signal) =>
    client.callTool({ name: 'lane_open', arguments: args }, undefined, { signal });
  return {
    open,
    trace,
    entered: entered.promise,
    resume: resume.resolve,
    wait: (waitSeconds = 1) => open({ action: 'wait', surfaceId, interventionId, waitSeconds }),
  };
}
async function bounded(operation) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error('Handback call did not settle before the stalled operation')),
          3000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

for (const phase of ['negotiation', 'queue', 'read']) {
  test(
    'handback budget includes ' + phase + ' and cannot publish a late return',
    { timeout: 10000 },
    async (t) => {
      const f = await fixture(t, phase === 'negotiation' ? '__hello' : 'status');
      const prior = phase === 'queue' ? f.open({ action: 'status' }) : undefined;
      if (prior) await f.entered;
      const outcome = await bounded(f.wait());
      assert.equal(outcome.isError, true);
      assert.equal(outcome.structuredContent.code, 'RESOURCE_BUSY');
      assert.equal(outcome.structuredContent.retrySafe, true);
      assert.equal(outcome.structuredContent.mayHaveExecuted, false);
      f.resume();
      if (prior) assert.equal((await prior).structuredContent.surface.control, 'AGENT_CONTROL');
      assert.equal((await f.wait()).structuredContent.state, 'returned');
      const prefix = phase === 'negotiation' ? ['__hello'] : [];
      // The old queue entry must not dispatch. An issued read drains on the original socket.
      assert.deepEqual(f.trace, [
        ...prefix,
        '__hello',
        '__resume',
        ...(phase === 'negotiation' ? [] : ['status']),
        'status',
      ]);
    },
  );
}

test(
  'explicit release can interrupt a stalled handback read on a recoverable lease',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status');
    const pending = f.wait(20);
    await f.entered;
    assert.equal((await bounded(f.open({ action: 'release' }))).structuredContent.released, true);
    assert.equal((await pending).structuredContent.code, 'OPERATION_CANCELLED');
    f.resume();
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status']);
    assert.equal((await f.wait()).structuredContent.state, 'returned');
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status', '__hello', '__resume', 'status']);
  },
);

test(
  'a cancelled queued status cannot block release of a stalled handback poll',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status');
    const pending = f.wait(20);
    await f.entered;
    const controller = new AbortController();
    const cancelled = assert.rejects(f.open({ action: 'status' }, controller.signal));
    // Invalid waits are handled outside the serial queue and act as
    // barriers for the two preceding stdio messages.
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    controller.abort();
    await cancelled;
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    const released = await bounded(f.open({ action: 'release' }));
    assert.equal(released.structuredContent.released, true);
    assert.equal((await pending).structuredContent.code, 'OPERATION_CANCELLED');
    f.resume();
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status']);
  },
);

test(
  'queued cancellations restore capacity behind a live command without bypassing it',
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t, 'status');
    const first = f.open({ action: 'status' });
    await f.entered;
    const controllers = Array.from({ length: 127 }, () => new AbortController());
    const waiting = controllers.map(({ signal }) =>
      assert.rejects(f.open({ action: 'status' }, signal)),
    );
    const full = await bounded(f.open({ action: 'status' }));
    assert.equal(full.structuredContent.code, 'QUEUE_FULL');
    for (const controller of controllers) controller.abort();
    await Promise.all(waiting);
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    const follow = f.open({ action: 'status' });
    const release = f.open({ action: 'release' });
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status']);
    f.resume();
    for (const reply of await Promise.all([first, follow])) {
      assert(!reply.isError, reply.structuredContent.code);
      assert.equal(reply.structuredContent.surface.control, 'AGENT_CONTROL');
    }
    assert.equal((await release).structuredContent.released, true);
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status', 'status']);
  },
);

test(
  'release stops an unfinished handback negotiation without claiming a connected lease',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, '__hello');
    const pending = f.wait(20);
    await f.entered;
    const result = await bounded(f.open({ action: 'release' }));
    assert.equal(result.structuredContent.released, false);
    assert.equal((await pending).structuredContent.code, 'OPERATION_CANCELLED');
    f.resume();
    assert.equal((await f.wait()).structuredContent.state, 'returned');
    assert.deepEqual(f.trace, ['__hello', '__hello', '__resume', 'status']);
  },
);

test(
  'repeated expired waits cannot strand a recoverable lease behind a read',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status');
    for (let i = 0; i < 2; i++)
      assert.equal((await bounded(f.wait())).structuredContent.code, 'RESOURCE_BUSY');
    const released = await bounded(f.open({ action: 'release' }));
    assert.equal(released.structuredContent.released, true);
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status']);
  },
);

test(
  'release cannot bypass a queued command or interrupt an ordinary status',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status');
    const first = f.open({ action: 'status' });
    await f.entered;
    const second = f.open({ action: 'status' });
    const released = f.open({ action: 'release' });
    // An invalid handback request is answered outside the serial queue.
    const barrier = await f.open({ action: 'wait' });
    assert.equal(barrier.structuredContent.code, 'INVALID_REQUEST');
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status']);
    f.resume();
    for (const reply of await Promise.all([first, second]))
      assert.equal(reply.structuredContent.surface.control, 'AGENT_CONTROL');
    assert.equal((await released).structuredContent.released, true);
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status', 'status']);
  },
);

test(
  'a command queued after a handback read keeps its place before release',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status');
    const pending = f.wait(20);
    await f.entered;
    const status = f.open({ action: 'status' });
    const released = f.open({ action: 'release' });
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    f.resume();
    assert.equal((await pending).structuredContent.state, 'returned');
    assert.equal((await status).structuredContent.surface.control, 'AGENT_CONTROL');
    assert.equal((await released).structuredContent.released, true);
    assert.deepEqual(f.trace, ['__hello', '__resume', 'status', 'status']);
  },
);

test(
  'a nonrecoverable lease rejects release without dropping a handback read',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, 'status', false);
    const pending = f.wait(10);
    await f.entered;
    const released = f.open({ action: 'release' });
    assert.equal((await f.open({ action: 'wait' })).structuredContent.code, 'INVALID_REQUEST');
    f.resume();
    assert.equal((await pending).structuredContent.state, 'returned');
    assert.equal((await released).structuredContent.code, 'CAPABILITY_DENIED');
    assert.equal((await f.wait()).structuredContent.state, 'returned');
    assert.deepEqual(f.trace, ['__hello', 'status', 'status']);
  },
);
