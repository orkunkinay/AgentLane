// Real broker, socket and operation journal with a synthetic renderer.
// A busy owner spends most of the burst before a fresh peer joins.
// Refused stale clicks consume admission credits without any website effect.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { NativeDecoder, nativeFrame } from '../src/framing.js';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE || '.');
const trials = Number(process.env.AGENTLANE_TRIALS ?? 3);
assert(Number.isInteger(trials) && trials >= 1 && trials <= 30);
for (let trial = 0; trial < trials; trial++) {
  for (const kind of ['structure', 'screenshot']) {
    const result = await run(kind);
    console.log(JSON.stringify({ trial, kind, ...result }));
  }
}

async function run(kind) {
  const root = await mkdtemp(join(tmpdir(), 'al-peer-'));
  const signal = AbortSignal.timeout(30000);
  const host = spawn(process.execPath, [join(source, 'src/native-host.js')], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      AGENTLANE_STATE_DIR: root,
      AGENTLANE_RESOURCE_MODE: 'conserve',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exit = once(host, 'exit');
  const sockets = [];
  const roles = new Map();
  const dispatched = [];
  const decoder = new NativeDecoder();
  const fences = new EventTarget();
  const ready = once(fences, 'ready', { signal });
  host.stdout.pipe(decoder);
  const reply = (value) => host.stdin.write(nativeFrame(value));
  decoder.on('data', (m) => {
    if (m.event === 'ready')
      return reply({
        event: 'disclosure',
        version: 2,
        collaboration: 1,
        captureFence: 1,
        environmentId: randomUUID(),
      });
    if (m.event === 'disclosureAccepted') return fences.dispatchEvent(new Event('ready'));
    if (m.event === 'captureFence') return fences.dispatchEvent(new Event(roles.get(m.session)));
    if (m.op === 'disconnect') return;
    if (m.op === 'open') {
      const role = new URL(m.args.url).pathname.slice(1);
      roles.set(m.session, role);
      return reply({ id: m.id, result: { id: randomUUID(), opened: true } });
    }
    if (m.op === 'click')
      return reply({
        id: m.id,
        error: 'Stale frame',
        details: { code: 'OBSERVATION_REQUIRED', mayHaveExecuted: false },
      });
    assert.equal(m.op, kind);
    dispatched.push(roles.get(m.session));
    reply({ id: m.id, result: { observed: true } });
  });
  async function owner(role) {
    const socket = createConnection(join(root, 'browser.sock'));
    sockets.push(socket);
    await once(socket, 'connect', { signal });
    const input = createInterface({ input: socket });
    const call = async (op, args = {}) => {
      const id = randomUUID();
      const pending = once(input, 'line', { signal });
      socket.write(JSON.stringify({ id, op, args }) + '\n');
      const result = JSON.parse((await pending)[0]);
      assert.equal(result.id, id);
      return result;
    };
    assert.equal((await call('__hello')).result.protocol, 2);
    assert.equal(
      (await call('open', { url: 'https://fixture.test/' + role })).result?.opened,
      true,
    );
    return call;
  }
  const stale = async (call) => {
    const refusal = await call('click', { x: 10, y: 10, frame: randomUUID() });
    if (refusal.details?.code === 'OBSERVATION_REQUIRED') return false;
    assert.equal(refusal.details?.code, 'RESOURCE_BUSY');
    assert.equal(refusal.details.mayHaveExecuted, false);
    return refusal.details.resource;
  };
  try {
    await ready;
    const first = await owner('first');
    for (let i = 0; i < 36; i++) assert.equal(await stale(first), false);
    const peer = await owner('peer');
    let denied,
      attempts = 0;
    while (attempts++ < 48 && !(denied = await stale(peer))) {}
    assert.equal(denied?.scope, 'shared', 'Expected a depleted shared allowance');
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const observe = async (call) => {
      assert.equal((await call(kind)).result?.observed, true);
      return elapsed();
    };
    // A fence confirms queue entry, without timing a sleep between arrivals.
    const queued = once(fences, 'first', { signal });
    const busy = observe(first);
    busy.catch(() => {});
    await queued;
    const peerArrivalMs = elapsed();
    const [firstMs, peerMs] = await Promise.all([busy, observe(peer)]);
    assert.deepEqual(dispatched.slice().sort(), ['first', 'peer']);
    return { mode: denied.mode, attempts, peerArrivalMs, firstMs, peerMs, dispatched };
  } finally {
    for (const socket of sockets) socket.destroy();
    host.stdin.end();
    await exit;
    await rm(root, { recursive: true, force: true });
  }
}
