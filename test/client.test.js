import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'al-client-'));
process.env.AGENTLANE_STATE_DIR = dir;
const { BrowserClient } = await import('../src/client.js');

test('client correlates replies and preserves fragmented UTF-8 without completing on a stale ID', async () => {
  const server = net.createServer((socket) => {
    socket.on('data', async (chunk) => {
      const request = JSON.parse(chunk.toString());
      if (request.op === '__hello') {
        socket.write(JSON.stringify({ id: request.id, result: { protocol: 2 } }) + '\n');
        return;
      }
      socket.write(
        JSON.stringify({
          id: request.id,
          event: 'accepted',
          operationId: '8f80cb12-32a2-4431-a576-178e200e860a',
        }) + '\n',
      );
      socket.write(JSON.stringify({ id: 'late-old-id', result: { wrong: true } }) + '\n');
      const frame = Buffer.from(
        JSON.stringify({ id: request.id, result: { text: 'こんにちは 🧪' } }) + '\n',
      );
      for (const byte of frame) {
        socket.write(Buffer.from([byte]));
        await new Promise(setImmediate);
      }
    });
  });
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient();
  try {
    assert.deepEqual(await client.call('screenshot'), { text: 'こんにちは 🧪' });
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('cancellation before dispatch creates no connection and cancellation after dispatch is uncertain', async () => {
  const before = new AbortController();
  before.abort();
  const idle = new BrowserClient();
  await assert.rejects(
    idle.call('click', {}, { signal: before.signal }),
    (e) => e.details.code === 'OPERATION_CANCELLED' && !e.details.mayHaveExecuted,
  );
  assert.equal(idle.socket, undefined);
  await mkdir(dir, { mode: 0o700 });
  const controller = new AbortController();
  let calls = 0;
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      if (request.op === '__hello')
        socket.write(JSON.stringify({ id: request.id, result: { protocol: 2 } }) + '\n');
      else {
        calls++;
        controller.abort();
      }
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient();
  try {
    await assert.rejects(
      client.call('click', {}, { signal: controller.signal }),
      (e) => e.details.code === 'OPERATION_OUTCOME_UNKNOWN' && e.details.mayHaveExecuted,
    );
    assert.equal(calls, 1);
  } finally {
    client.close();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});

test('cancelling capability negotiation closes only the pending transport and permits a new call', async () => {
  await mkdir(dir, { mode: 0o700 });
  const controller = new AbortController();
  const waiting = Promise.withResolvers();
  const departed = Promise.withResolvers();
  const priorKey = process.env.AGENTLANE_SESSION_FILE;
  delete process.env.AGENTLANE_SESSION_FILE;
  const observed = [];
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      observed.push(request.op);
      if (request.op === '__hello') {
        socket.write(
          JSON.stringify({
            id: request.id,
            result: {
              protocol: 2,
              collaboration: true,
              journal: true,
              browserEnvironmentId: 'fixture',
            },
          }) + '\n',
        );
      } else if (request.op === '__resume' && !controller.signal.aborted) {
        socket.once('close', departed.resolve);
        waiting.resolve();
      } else {
        const result =
          request.op === '__resume' ? { recoveryRequired: true } : { surface: 'fixture' };
        socket.write(JSON.stringify({ id: request.id, result }) + '\n');
      }
    });
  });
  const client = new BrowserClient({ transient: true });
  try {
    await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
    const cancelled = assert.rejects(
      client.call('status', {}, { signal: controller.signal }),
      (error) => error.details.code === 'OPERATION_CANCELLED' && !error.details.mayHaveExecuted,
    );
    await waiting.promise;
    controller.abort();
    await cancelled;
    await departed.promise;
    assert.deepEqual(observed, ['__hello', '__resume']);
    const next = new AbortController();
    assert.deepEqual(await client.call('status', {}, { signal: next.signal }), {
      surface: 'fixture',
    });
    next.abort();
    assert.equal(client.socket.destroyed, false);
    assert.deepEqual(observed, ['__hello', '__resume', '__hello', '__resume', 'status']);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
    if (priorKey !== undefined) process.env.AGENTLANE_SESSION_FILE = priorKey;
  }
});

test('a guarded companion requires support on its own broker connection', async () => {
  await mkdir(dir, { mode: 0o700 });
  const observed = [];
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      observed.push(request.op);
      const result = request.op === '__hello' ? { protocol: 2 } : { opened: true };
      socket.write(JSON.stringify({ id: request.id, result }) + '\n');
    }),
  );
  const client = new BrowserClient({ ephemeral: true });
  try {
    await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
    const args = { companionParent: { requireBrokerFence: true } };
    const guarded = client.call('open', args);
    args.companionParent.requireBrokerFence = false;
    await assert.rejects(
      guarded,
      (error) =>
        error.details.code === 'BROWSER_BRIDGE_UPGRADE_REQUIRED' && !error.details.mayHaveExecuted,
    );
    assert.deepEqual(observed, ['__hello']);
    assert.deepEqual(await client.call('open'), { opened: true });
    assert.deepEqual(observed, ['__hello', 'open']);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('an older native bridge is detected before any browser operation is dispatched', async () => {
  await mkdir(dir, { mode: 0o700 });
  const observed = [];
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      observed.push(request.op);
      socket.write(
        JSON.stringify({ id: 'old-native-routing-id', error: 'Unsupported operation' }) + '\n',
      );
    }),
  );
  await new Promise((r) => server.listen(join(dir, 'browser.sock'), r));
  const client = new BrowserClient();
  try {
    await assert.rejects(
      client.call('click'),
      (e) => e.details.code === 'BROWSER_BRIDGE_UPGRADE_REQUIRED' && !e.details.mayHaveExecuted,
    );
    assert.deepEqual(observed, ['__hello']);
  } finally {
    client.close();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});

test('a full broker refuses negotiation without dispatch and accepts a fresh request when ready', async () => {
  await mkdir(dir, { mode: 0o700 });
  const observed = [];
  let full = true;
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      observed.push(request.op);
      if (full) socket.end('{"event":"capacity"}\n');
      else {
        const result =
          request.op === '__hello' ? { protocol: 2, collaboration: true } : { surface: null };
        socket.write(JSON.stringify({ id: request.id, result }) + '\n');
      }
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient({ ephemeral: true });
  try {
    await assert.rejects(
      client.call('status'),
      (error) =>
        error.details?.code === 'BROWSER_BROKER_CAPACITY' &&
        error.details.mayHaveExecuted === false &&
        error.details.retrySafe === true &&
        error.details.humanActionRequired === false,
    );
    assert.deepEqual(observed, ['__hello']);
    full = false;
    assert.deepEqual(await client.call('status'), { surface: null });
    assert.deepEqual(observed, ['__hello', '__hello', 'status']);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('a bound client waits for browser identity after native startup and refuses a different environment', async () => {
  await mkdir(dir, { mode: 0o700 });
  let helloCount = 0;
  let statusCount = 0;
  let environment = 'expected';
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      let result;
      if (request.op === '__hello') {
        helloCount++;
        result =
          helloCount === 1
            ? { protocol: 2, journal: false }
            : {
                protocol: 2,
                journal: true,
                collaboration: true,
                browserEnvironmentId: environment,
              };
      } else {
        assert.equal(request.op, 'status');
        statusCount++;
        result = { surface: null };
      }
      socket.write(JSON.stringify({ id: request.id, result }) + '\n');
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient({ environment, ephemeral: true });
  try {
    assert.deepEqual(await client.call('status'), { surface: null });
    assert.equal(helloCount, 2);
    client.close();
    environment = 'other';
    await assert.rejects(
      client.call('status'),
      (error) => error.details.code === 'SESSION_RECOVERY_FAILED',
    );
    assert.equal(statusCount, 1);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('release closes only a negotiated recoverable session and never opens a connection', async () => {
  await mkdir(dir, { mode: 0o700, recursive: true });
  const sockets = [];
  const operations = [];
  const pendingStatus = Promise.withResolvers();
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on('data', (chunk) => {
      const { id, op } = JSON.parse(chunk.toString());
      operations.push(op);
      if (op === 'status') {
        pendingStatus.resolve(() =>
          socket.write(JSON.stringify({ id, result: { surface: null } }) + '\n'),
        );
        return;
      }
      const result =
        op === '__hello'
          ? { protocol: 2, journal: true, collaboration: true, browserEnvironmentId: 'browser' }
          : { sessionId: 'known-owner', browserEnvironmentId: 'browser' };
      socket.write(JSON.stringify({ id, result }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const recoverable = new BrowserClient({ transient: true });
  const ephemeral = new BrowserClient({ ephemeral: true });
  try {
    assert.deepEqual(await recoverable.release(), { released: false });
    assert.equal(sockets.length, 0);
    await ephemeral.connect();
    await assert.rejects(
      ephemeral.release(),
      (error) => error.details?.code === 'CAPABILITY_DENIED',
    );
    assert.equal(ephemeral.socket.destroyed, false);

    await recoverable.connect();
    const reading = recoverable.call('status');
    const reply = await pendingStatus.promise;
    await assert.rejects(recoverable.release(), (error) => error.details?.code === 'RESOURCE_BUSY');
    assert.equal(recoverable.socket.destroyed, false);
    reply();
    await reading;
    const disconnect = once(sockets[1], 'close');
    assert.deepEqual(await recoverable.release(), { released: true });
    await disconnect;
    assert.deepEqual(operations, ['__hello', '__hello', '__resume', 'status']);
    assert.deepEqual(await recoverable.release(), { released: false });
    await recoverable.connect();
    assert.equal(sockets.length, 3);
  } finally {
    recoverable.close();
    ephemeral.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('a receipt grant never crosses an older broker handshake', async () => {
  await mkdir(dir, { mode: 0o700 });
  const environment = 'test-environment';
  const ops = [];
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const { op, id } = JSON.parse(chunk.toString());
      ops.push(op);
      socket.write(
        JSON.stringify({
          id,
          result: {
            protocol: 2,
            journal: true,
            browserEnvironmentId: environment,
            scopedBrowser: 2,
            scopedReceipts: 1,
            grantBinding: {},
            bound: true,
          },
        }) + '\n',
      );
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient({
    environment,
    ephemeral: true,
    grant: {
      token: 'test-token',
      bindingVersion: 1,
      policy: { actions: [{ receipt: 'intent' }] },
    },
  });
  try {
    await assert.rejects(
      client.connect(),
      (error) => error.details?.code === 'BROWSER_BRIDGE_UPGRADE_REQUIRED',
    );
    assert.deepEqual(ops, ['__hello']);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('scoped admission totals ignore stale, duplicated, unbounded or unrelated events', async () => {
  await mkdir(dir, { mode: 0o700 });
  const environment = 'test-environment';
  const samples = [
    { queueMs: 22, rateDeferrals: 1, secret: 'private label' },
    { queueMs: 0, rateDeferrals: 0 },
    { queueMs: 105, rateDeferrals: 2 },
    { queueMs: -1, rateDeferrals: 2 },
    { queueMs: '23', rateDeferrals: 1 },
    { queueMs: 13000, rateDeferrals: 0 },
    { queueMs: 11, rateDeferrals: -1 },
    { queueMs: 12, rateDeferrals: 99999999 },
    { queueMs: 10, rateDeferrals: 1.5 },
    null,
  ];
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const { op, id } = JSON.parse(chunk.toString());
      const respond = (message) => socket.write(JSON.stringify({ id, ...message }) + '\n');
      if (op === '__hello')
        return respond({
          result: {
            protocol: 2,
            journal: true,
            browserEnvironmentId: environment,
            scopedBrowser: 2,
            grantBinding: {},
          },
        });
      if (op === '__grant') return respond({ result: { bound: true } });
      const receipt = {
        event: 'accepted',
        operationId: id,
        admission: { queueMs: 500, rateDeferrals: 3 },
      };
      respond({ ...receipt, id: 'unrelated' });
      respond({ ...receipt, admission: op === 'open' ? receipt.admission : samples.shift() });
      respond(receipt);
      respond({ result: { ok: true } });
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient({
    environment,
    ephemeral: true,
    grant: { token: 'fixture', bindingVersion: 1, policy: { actions: [] } },
  });
  try {
    assert.equal((await client.call('open')).ok, true);
    assert.equal(client.captureAdmission(), undefined);
    const n = samples.length;
    for (let i = 0; i < n; i++) assert.equal((await client.call('semantic')).ok, true);
    assert.deepEqual(client.captureAdmission(), {
      admitted: 3,
      rateLimited: 2,
      rateDeferrals: 3,
      queueMs: 127,
      maxQueueMs: 105,
    });
    client.captureAdmission().admitted = 0;
    assert.equal(client.captureAdmission().admitted, 3);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('invalid or oversized envelopes fail before connecting or claiming ownership', async () => {
  const client = new BrowserClient({ ephemeral: true });
  const circular = { privateField: 'synthetic value' };
  circular.self = circular;
  for (const args of [circular, { text: '\0'.repeat(22000) }, { text: 1n }]) {
    await assert.rejects(client.call('open', args), (error) => {
      assert.equal(error.details?.code, 'INVALID_REQUEST');
      assert.equal(error.details.mayHaveExecuted, false);
      assert.equal(JSON.stringify(error.details).includes('synthetic value'), false);
      return true;
    });
    assert.equal(client.socket, undefined);
    assert.equal(client.pending, undefined);
    assert.equal(client.mayOwnTab, undefined);
    assert.equal(client.callInProgress, false);
  }
});

test('an oversized grant is refused locally after hello without sending the ticket', async () => {
  await mkdir(dir, { mode: 0o700, recursive: true });
  const environment = 'fixture-environment';
  const deliveries = [];
  const disconnected = Promise.withResolvers();
  const server = net.createServer((socket) => {
    socket.once('close', disconnected.resolve);
    socket.on('data', (chunk) => {
      deliveries.push(chunk.length);
      if (deliveries.length > 1) return socket.destroy();
      const { id, op } = JSON.parse(chunk.toString());
      assert.equal(op, '__hello');
      const result = {
        protocol: 2,
        journal: true,
        browserEnvironmentId: environment,
        scopedBrowser: 2,
        grantBinding: {},
      };
      socket.write(JSON.stringify({ id, result }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  const client = new BrowserClient({
    ephemeral: true,
    environment,
    grant: { bindingVersion: 1, token: 'private-ticket', policy: { contents: 'a'.repeat(131072) } },
  });
  try {
    await assert.rejects(client.connect(), (error) => {
      assert.equal(error.details?.code, 'INVALID_REQUEST');
      assert.equal(error.details.mayHaveExecuted, false);
      assert(!error.message.includes('private-ticket'));
      return true;
    });
    await disconnected.promise;
    assert.equal(deliveries.length, 1);
    assert.equal(client.pending, null);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('closing a dispatched action preserves its unknown outcome without replay', async () => {
  await mkdir(dir, { mode: 0o700 });
  const client = new BrowserClient();
  const seen = [];
  const server = net.createServer((socket) =>
    socket.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString());
      seen.push(request.op);
      if (request.op === '__hello') {
        socket.write(JSON.stringify({ id: request.id, result: { protocol: 2 } }) + '\n');
      } else client.close();
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
  try {
    await assert.rejects(
      client.call('click'),
      (error) =>
        error.details.code === 'OPERATION_OUTCOME_UNKNOWN' &&
        error.details.mayHaveExecuted === true,
    );
    assert.deepEqual(seen, ['__hello', 'click']);
  } finally {
    client.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('raw unknown receipts preserve recovery intent even with false or absent execution flags', async (t) => {
  const prior = process.env.AGENTLANE_SESSION_FILE;
  delete process.env.AGENTLANE_SESSION_FILE;
  t.after(() => {
    if (prior === undefined) delete process.env.AGENTLANE_SESSION_FILE;
    else process.env.AGENTLANE_SESSION_FILE = prior;
  });
  for (const [code, flag, uncertain] of [
    ['OPERATION_OUTCOME_UNKNOWN', false, true],
    ['OPERATION_OUTCOME_UNKNOWN', undefined, true],
    ['CAPABILITY_DENIED', false, false],
  ]) {
    await mkdir(dir, { mode: 0o700, recursive: true });
    const observed = [];
    const server = net.createServer((socket) => {
      let pending = '';
      socket.on('data', (chunk) => {
        pending += chunk;
        for (;;) {
          const end = pending.indexOf('\n');
          if (end < 0) break;
          const request = JSON.parse(pending.slice(0, end));
          pending = pending.slice(end + 1);
          observed.push(request);
          const response =
            request.op === 'open'
              ? {
                  error: 'Synthetic interrupted open',
                  details: {
                    code,
                    retrySafe: true,
                    ...(flag === undefined ? {} : { mayHaveExecuted: flag }),
                  },
                }
              : {
                  result:
                    request.op === '__hello'
                      ? {
                          protocol: 2,
                          journal: true,
                          collaboration: true,
                          browserEnvironmentId: 'fixture',
                        }
                      : request.op === '__resume'
                        ? { sessionId: 'fixture', browserEnvironmentId: 'fixture' }
                        : { surface: null },
                };
          socket.write(JSON.stringify({ id: request.id, ...response }) + '\n');
        }
      });
    });
    await new Promise((resolve) => server.listen(join(dir, 'browser.sock'), resolve));
    const client = new BrowserClient({ transient: true });
    try {
      await assert.rejects(client.call('open', { url: 'https://fixture.invalid/' }), (error) => {
        assert.equal(error.details.code, code);
        assert.equal(error.details.mayHaveExecuted, uncertain);
        assert.equal(error.details.retrySafe, !uncertain);
        return true;
      });
      assert.equal(Boolean(client.mayOwnTab), uncertain);
      client.close();
      await client.call('status');
      const resumes = observed.filter((request) => request.op === '__resume');
      assert.equal(resumes.length, 2);
      assert.equal(resumes[1].args.recover, uncertain);
      assert.equal(observed.filter((request) => request.op === 'open').length, 1);
    } finally {
      client.close();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  }
});
