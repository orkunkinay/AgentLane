import test from 'node:test';
import assert from 'node:assert/strict';
import { once, on } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeDecoder, nativeFrame } from '../src/framing.js';
import { issueGrant } from '../src/platform/grants.js';

test(
  'native dispatch only accepts a bound grant, masks pixels and fences in-flight revocation',
  { timeout: 20000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'al-scope-'));
    const child = spawn(process.execPath, ['src/native-host.js'], {
      env: { ...process.env, AGENTLANE_STATE_DIR: root },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    const decoder = new NativeDecoder();
    const frames = on(decoder, 'data', { close: ['end'] });
    child.stdout.pipe(decoder);
    const next = async () => (await frames.next()).value[0];
    const sockets = [];
    t.after(async () => {
      sockets.forEach((s) => s.destroy());
      child.stdin.end();
      await exited;
      const journal = await readFile(join(root, 'operations.sqlite'));
      for (const sentinel of [
        'synthetic-private-input',
        'https://demo.invalid',
        'secret image',
        'private reply',
      ])
        assert(!journal.includes(sentinel));
      await rm(root, { recursive: true, force: true });
    });
    const connect = async () => {
      const socket = createConnection(join(root, 'browser.sock'));
      sockets.push(socket);
      await once(socket, 'connect');
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      return async (op, args, extras = {}) => {
        const id = randomUUID();
        socket.write(JSON.stringify({ id, op, args, ...extras }) + '\n');
        const result = JSON.parse((await lines.next()).value);
        assert.equal(result.id, id);
        return result;
      };
    };
    assert.equal((await next()).event, 'ready');
    const environmentId = randomUUID();
    const send = (m) => child.stdin.write(nativeFrame(m));
    send({
      event: 'disclosure',
      version: 2,
      collaboration: 1,
      captureFence: 1,
      scopedBrowser: 2,
      environmentId,
    });
    assert.equal((await next()).event, 'disclosureAccepted');
    const owner = await connect(),
      peer = await connect();
    const origin = 'https://demo.invalid',
      url = origin + '/';
    const ticket = issueGrant(root, environmentId, {
      tenant: 'tenant',
      user: 'me',
      agent: 'agent',
      objective: 'check',
      origin,
      urls: [url],
      readRoles: ['textbox'],
      actions: [
        {
          id: 'entry',
          name: 'Query',
          role: 'textbox',
          mode: 'fill',
          value: 'synthetic-private-input',
        },
      ],
      expiresAt: Date.now() + 30000,
    });
    assert.equal((await owner('__grant', ticket)).result.bound, true);
    assert.equal((await peer('__grant', ticket)).details.code, 'CAPABILITY_DENIED');
    assert.equal(
      (await peer('semantic', {}, { scope: { id: 'fake' } })).details.code,
      'CAPABILITY_DENIED',
    );
    assert.equal((await owner('click', {})).details.code, 'CAPABILITY_DENIED');
    const opening = owner(
      'open',
      { url },
      { session: 'foreign', scope: { id: 'fake', pixels: true } },
    );
    const open = await next();
    assert.notEqual(open.session, 'foreign');
    assert.equal(open.scope.pixels, false);
    assert.equal(open.scope.origin, origin);
    assert.deepEqual(open.scope.urls, [url]);
    const confirm = async (request, session) => {
      send({ event: 'scopeCheck', id: request.id, scopeId: request.scope.id, session });
      const response = await next();
      assert.equal(response.event, 'scopeDecision');
      assert.equal(response.id, request.id);
      return response.allowed;
    };
    assert.equal(await confirm(open, 'foreign'), false);
    assert.equal(await confirm(open, open.session), true);
    assert.equal(await confirm(open, open.session), false);
    send({ id: open.id, result: { id: randomUUID(), opened: true } });
    assert((await opening).result.opened);
    const shot = owner('screenshot', {});
    assert.equal((await next()).event, 'captureFence');
    const capture = await next();
    send({ id: capture.id, result: { frame: randomUUID(), data: 'secret image' } });
    const response = await shot;
    assert(response.result.frame);
    assert(!response.result.data);
    const limited = owner('semantic', {});
    assert.equal((await next()).event, 'captureFence');
    const restricted = await next();
    send({
      id: restricted.id,
      result: {
        items: [
          { role: 'textbox', name: 'Query' },
          { role: 'heading', name: 'Private' },
        ],
      },
    });
    assert.deepEqual((await limited).result.items, [{ role: 'textbox', name: 'Query' }]);
    const observed = owner('semantic', {});
    assert.equal((await next()).event, 'captureFence');
    const read = await next();
    ticket.revoke();
    send({ id: read.id, result: { items: ['private reply'] } });
    const denied = await observed;
    assert(!denied.result);
    assert.equal(denied.details.code, 'GRANT_REVOKED');
    assert.equal((await owner('semantic', {})).details.code, 'GRANT_REVOKED');
    const closing = owner('close', {});
    const close = await next();
    assert.equal(close.session, open.session);
    send({ id: close.id, result: { closed: true } });
    assert((await closing).result.closed);

    const idle = await connect();
    const expired = once(sockets.at(-1), 'close');
    const short = issueGrant(root, environmentId, {
      ...ticket.policy,
      budgets: { ms: 1250 },
    });
    assert.equal((await idle('__grant', short)).result.bound, true);
    assert((await idle('__resume', { token: short.token })).error);
    const idleOpening = idle('open', { url });
    const idleOpen = await next();
    assert.notEqual(idleOpen.session, open.session);
    send({ id: idleOpen.id, result: { id: randomUUID(), opened: true } });
    assert((await idleOpening).result.opened);
    await expired;
    const disconnect = await next();
    assert.equal(disconnect.op, 'disconnect');
    assert.equal(disconnect.session, idleOpen.session);
    assert.equal((await peer('__hello', {})).result.browserEnvironmentId, environmentId);
    assert.equal((await (await connect())('__grant', short)).details.code, 'CAPABILITY_DENIED');
  },
);
