// A real private broker, socket and one-use grants. Only the token refill
// and Chrome's acknowledgement are controlled by this fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeDecoder, nativeFrame } from '../src/framing.js';
import { issueGrant } from '../src/platform/grants.js';
import { pauseGenerationFile } from '../src/attention-control.js';

async function fixture(t, refuseInBrowser = false) {
  const root = await mkdtemp(join(tmpdir(), 'al-open-'));
  const refill = join(root, 'refill');
  const preload = `
    import {existsSync} from 'node:fs';
    import {AttentionFirewall} from '${new URL('../src/attention-firewall.js', import.meta.url).href}';
    const original = AttentionFirewall.prototype.require;
    const seen = new WeakSet();
    AttentionFirewall.prototype.require = function (op, context) {
      if (op === 'open' || op === 'navigate') {
        this.policy = () => ({mode: 'conserve', unitsPerSecond: 12, allowExpensive: true});
        this.budget = existsSync(${JSON.stringify(refill)}) ? 1 : 0;
        this.last = this.clock();
        if (!seen.has(context.owner)) {
          seen.add(context.owner);
          process.send('waiting');
        }
      }
      return original.call(this, op, context);
    };
  `;
  const child = spawn(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'src/native-host.js'],
    {
      env: { PATH: process.env.PATH, HOME: root, AGENTLANE_STATE_DIR: root },
      stdio: ['pipe', 'pipe', 'inherit', 'ipc'],
    },
  );
  const exited = once(child, 'exit');
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.destroy());
    child.stdin.end();
    if (child.connected) child.disconnect();
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  const decoder = new NativeDecoder();
  const send = (m) => child.stdin.write(nativeFrame(m));
  const environmentId = randomUUID();
  child.stdout.pipe(decoder);
  assert.equal((await once(decoder, 'data'))[0].event, 'ready');
  send({
    event: 'disclosure',
    version: 2,
    collaboration: 1,
    captureFence: 1,
    scopedBrowser: 2,
    scopedReceipts: 2,
    receiptConsent: true,
    environmentId,
    settingsVersion: randomUUID(),
  });
  assert.equal((await once(decoder, 'data'))[0].event, 'disclosureAccepted');
  const sent = [];
  const disconnected = Promise.withResolvers();
  decoder.on('data', (m) => {
    if (m.op === 'disconnect') return disconnected.resolve();
    sent.push(m.op);
    if (refuseInBrowser)
      return send({
        id: m.id,
        error: 'Downstream refusal',
        details: {
          code: 'RESOURCE_BUSY',
          mayHaveExecuted: false,
          retrySafe: true,
          resource: { scope: 'shared', retryAfterMs: 10 },
        },
      });
    send({ id: m.id, result: { id: randomUUID(), opened: true } });
  });
  const origin = 'https://demo.invalid',
    url = origin + '/';
  const connect = async () => {
    const socket = createConnection(join(root, 'browser.sock'));
    sockets.push(socket);
    await once(socket, 'connect');
    const input = createInterface({ input: socket });
    socket.once('close', () => input.close());
    const lines = input[Symbol.asyncIterator]();
    const request = async (op, args) => {
      const id = randomUUID();
      socket.write(JSON.stringify({ id, op, args }) + '\n');
      const line = await lines.next();
      if (line.done) return null;
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      return reply;
    };
    const greeting = (await request('__hello', {})).result;
    const grant = issueGrant(
      root,
      environmentId,
      {
        tenant: 'tenant',
        user: 'operator',
        agent: 'client',
        objective: 'save',
        origin,
        urls: [url],
        readRoles: ['button', 'status'],
        actions: [
          {
            id: 'save',
            mode: 'click',
            role: 'button',
            name: 'Save',
            receipt: 'test-receipt',
            expect: { role: 'status', name: 'Done' },
          },
        ],
        expiresAt: Date.now() + 30000,
      },
      greeting.grantBinding,
    );
    assert((await request('__grant', grant)).result.bound);
    return { grant, request, socket };
  };
  return { root, child, sent, url, connect, refill, disconnected: disconnected.promise };
}

test(
  'a disconnected open never reaches the browser after a peer refills',
  { timeout: 10000 },
  async (t) => {
    const { child, sent, url, connect, refill, disconnected } = await fixture(t);
    const first = await connect();
    const entered = once(child, 'message');
    first.grant.permit('open', { url });
    const pending = first.request('open', { url });
    await entered;
    first.socket.destroy();
    await disconnected;
    assert.equal(await pending, null);
    await writeFile(refill, '');
    const peer = await connect();
    peer.grant.permit('open', { url });
    assert((await peer.request('open', { url })).result.opened);
    assert.deepEqual(sent, ['open']);
  },
);

test(
  'a browser refusal cannot trigger another dispatch even if it resembles a refill',
  { timeout: 10000 },
  async (t) => {
    const { sent, url, connect, refill } = await fixture(t, true);
    const { grant, request } = await connect();
    await writeFile(refill, '');
    grant.permit('open', { url });
    const refused = await request('open', { url });
    assert.equal(refused.details.code, 'RESOURCE_BUSY');
    assert.equal(refused.error, 'Downstream refusal');
    grant.permit('open', { url });
    assert.equal((await request('open', { url })).details.code, 'CAPABILITY_DENIED');
    assert.deepEqual(sent, ['open']);
  },
);

for (const outcome of ['refill', 'pause', 'revoke', 'expiry']) {
  test('scoped open during a shared shortage: ' + outcome, { timeout: 10000 }, async (t) => {
    const { root, child, sent, url, connect, refill } = await fixture(t);
    const { grant, request } = await connect();
    const entered = once(child, 'message');
    grant.permit('open', { url });
    const opening = request('open', { url });
    assert.equal((await entered)[0], 'waiting');
    if (outcome === 'pause')
      await writeFile(join(root, pauseGenerationFile), randomUUID(), { mode: 0o600 });
    if (outcome === 'revoke') grant.revoke();
    if (outcome !== 'expiry') await writeFile(refill, '');
    const reply = await opening;
    if (outcome === 'refill') {
      assert.equal(reply.result?.opened, true);
      assert.deepEqual(sent, ['open']);
      assert.equal((await request('open', { url })).details.code, 'CAPABILITY_DENIED');
      await rm(refill);
      grant.permit('navigate', { url });
      const refused = await request('navigate', { url });
      assert.equal(refused.details.code, 'RESOURCE_BUSY');
      assert.equal(refused.details.mayHaveExecuted, false);
      assert(!refused.details.resource.waitExpired);
      assert.deepEqual(sent, ['open']);
    } else {
      const expected = {
        pause: 'OPERATION_CANCELLED',
        revoke: 'GRANT_REVOKED',
        expiry: 'RESOURCE_BUSY',
      };
      assert.equal(reply.details?.code, expected[outcome]);
      assert.equal(reply.details.mayHaveExecuted, false);
      if (outcome === 'expiry') assert.equal(reply.details.resource.waitExpired, true);
      assert.deepEqual(sent, []);
      if (outcome === 'expiry') {
        await writeFile(refill, '');
        // The consumed permit stays consumed. A new explicit command with
        // a new permit should still be able to open the first tab.
        assert.equal((await request('open', { url })).details.code, 'CAPABILITY_DENIED');
        grant.permit('open', { url });
        const retry = await request('open', { url });
        assert.equal(retry.result?.opened, true);
        assert.deepEqual(sent, ['open']);
      }
    }
  });
}
