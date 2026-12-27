import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
const root = await mkdtemp(join(tmpdir(), 'al-sdk-control-'));
process.env.AGENTLANE_STATE_DIR = root;
const { connectChrome } = await import('../src/platform/index.js');
const { BrowserClient } = await import('../src/client.js');
const { claimGrant } = await import('../src/platform/grants.js');
const { denied } = await import('../src/platform/policy.js');
after(() => rm(root, { recursive: true, force: true }));

async function fixture(t, options = {}) {
  const environment = randomUUID();
  const binding = { connection: randomUUID(), settings: randomUUID() };
  const state = { control: 'AGENT_CONTROL', removed: false, calls: [] };
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    let grant;
    createInterface({ input: socket }).on('line', (line) => {
      const { id, op, args } = JSON.parse(line);
      state.calls.push(op);
      try {
        let result;
        if (op === '__hello')
          result = {
            protocol: 2,
            journal: true,
            browserEnvironmentId: environment,
            collaboration: true,
            scopedBrowser: 2,
            grantBinding: binding,
          };
        else if (op === '__grant') {
          grant = claimGrant(root, environment, args, () => binding);
          result = { bound: true };
        } else {
          grant.allow(op, args);
          if (op === 'open') result = { opened: true, id: 'synthetic-owned-tab' };
          else if (op === 'handoff') {
            const confirmation = Object.hasOwn(options, 'confirmation')
              ? options.confirmation
              : true;
            if (confirmation === true) state.control = 'HUMAN_CONTROL';
            if (options.loseHandoff) {
              socket.destroy();
              return;
            }
            result = { handoffRequested: confirmation };
          } else if (op === 'screenshot')
            result = { data: 'iVBORw0KGgo=', frame: randomUUID(), revision: 'fixture' };
          else if (op === 'status')
            result = { surface: { id: 'synthetic-owned-tab', control: state.control } };
          else if (op === 'close') {
            if (state.control === 'HUMAN_CONTROL') throw denied('HUMAN_CONTROL');
            if (options.closeError) throw denied(options.closeError);
            state.removed = true;
            result = { closed: true };
          } else throw Error('Unexpected synthetic operation');
        }
        socket.write(JSON.stringify({ id, result }) + '\n');
      } catch (error) {
        socket.write(
          JSON.stringify({ id, error: 'Synthetic refusal', details: error.details }) + '\n',
        );
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      grant?.cleanup();
      if (state.control === 'AGENT_CONTROL') state.removed = true;
    });
  });
  await new Promise((resolve) => server.listen(join(root, 'browser.sock'), resolve));
  let session;
  t.after(async () => {
    await session?.close().catch(() => {});
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const controller = new AbortController();
  session = await connectChrome({
    environment,
    signal: controller.signal,
    policy: {
      tenant: 'fixture',
      user: 'fixture',
      agent: 'fixture',
      objective: 'fixture',
      origin: 'https://fixture.invalid',
      urls: ['https://fixture.invalid/'],
      pixels: true,
      expiresAt: Date.now() + 60000,
    },
  });
  await session.open();
  return { session, state, controller };
}

test('the Chrome SDK retains an acknowledged handoff when cancellation follows the native reply', async (t) => {
  const original = BrowserClient.prototype.call;
  let controller;
  t.mock.method(BrowserClient.prototype, 'call', async function (op, ...args) {
    const reply = await original.call(this, op, ...args);
    // All framing and reply correlation ran on the real local socket first.
    if (op === 'handoff') controller.abort();
    return reply;
  });
  const f = await fixture(t);
  controller = f.controller;
  assert.deepEqual(await f.session.handoff(), { state: 'human' });
  assert.equal(f.state.control, 'HUMAN_CONTROL');
  assert.equal(f.state.removed, false);
  assert.equal(f.state.calls.filter((op) => op === 'handoff').length, 1);
  await assert.rejects(f.session.waitForHandback(), { code: 'OPERATION_CANCELLED' });
  await f.session.close();
});

test('closing after a confirmed handoff disconnects without attempting to close the human tab', async (t) => {
  const f = await fixture(t);
  await f.session.handoff();
  await f.session.close();
  assert.equal(f.state.control, 'HUMAN_CONTROL');
  assert.equal(f.state.removed, false);
  assert.equal(f.state.calls.filter((op) => op === 'close').length, 0);
});

test('confirmed handback restores ordinary owned-tab cleanup', async (t) => {
  const f = await fixture(t);
  await f.session.handoff();
  f.state.control = 'AGENT_CONTROL';
  assert.deepEqual(await f.session.waitForHandback(), { state: 'agent' });
  await f.session.close();
  assert.equal(f.state.removed, true);
  assert.equal(f.state.calls.filter((op) => op === 'close').length, 1);
});

test('truthy malformed handoff confirmation does not claim human control', async (t) => {
  const f = await fixture(t, { confirmation: 'not-confirmed' });
  await assert.rejects(f.session.handoff(), { code: 'HANDOFF_FAILED' });
  assert.equal(f.state.control, 'AGENT_CONTROL');
});

test('lost handoff acknowledgement stays uncertain and is never replayed', async (t) => {
  const f = await fixture(t, { loseHandoff: true });
  await assert.rejects(
    f.session.handoff(),
    (error) => error.code === 'OPERATION_OUTCOME_UNKNOWN' && error.details.mayHaveExecuted === true,
  );
  assert.equal(f.state.control, 'HUMAN_CONTROL');
  assert.equal(f.state.calls.filter((op) => op === 'handoff').length, 1);
  await f.session.close();
  assert.equal(f.state.removed, false);
});

test('adapter receipt preservation never releases pixels after cancellation', async (t) => {
  const original = BrowserClient.prototype.call;
  let controller;
  t.mock.method(BrowserClient.prototype, 'call', async function (op, ...args) {
    const reply = await original.call(this, op, ...args);
    if (op === 'screenshot') controller.abort();
    return reply;
  });
  const f = await fixture(t);
  controller = f.controller;
  await assert.rejects(f.session.screenshot(), { code: 'OPERATION_CANCELLED' });
  assert.equal(f.state.calls.filter((op) => op === 'screenshot').length, 1);
});

test('ordinary owned-tab cleanup errors remain visible', async (t) => {
  const f = await fixture(t, { closeError: 'RESOURCE_BUSY' });
  await assert.rejects(f.session.close(), { code: 'RESOURCE_BUSY' });
  assert.equal(f.state.calls.filter((op) => op === 'close').length, 1);
});
