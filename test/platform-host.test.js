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
import { DatabaseSync } from 'node:sqlite';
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
        'opaque-test-intent',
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
    const settingsVersion = randomUUID();
    const send = (m) => child.stdin.write(nativeFrame(m));
    send({
      event: 'disclosure',
      version: 2,
      collaboration: 1,
      captureFence: 1,
      scopedBrowser: 2,
      receiptConsent: true,
      settingsVersion,
      environmentId,
    });
    assert.equal((await next()).event, 'disclosureAccepted');
    const owner = await connect(),
      peer = await connect();
    const origin = 'https://demo.invalid',
      url = origin + '/';
    const greeting = (await owner('__hello', {})).result;
    assert.equal(greeting.grantBinding.connection, greeting.connectionGeneration);
    assert.equal(greeting.grantBinding.settings, settingsVersion);
    assert.equal(greeting.scopedReceipts, undefined);
    const issue = (policy) => issueGrant(root, environmentId, policy, greeting.grantBinding);
    const ticket = issue({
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
    const short = issue({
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

    // Expire a second grant while its open acknowledgement is still pending.
    // An unrelated live client must remain usable after the late native frame.
    const delayed = await connect();
    const delayedSocket = sockets.at(-1);
    const delayedClosed = once(delayedSocket, 'close');
    const expiring = issue({ ...ticket.policy, budgets: { ms: 1250 } });
    assert.equal((await delayed('__grant', expiring)).result.bound, true);
    const endedRequest = assert.rejects(delayed('open', { url }), SyntaxError);
    const delayedOpen = await next();
    await delayedClosed;
    await endedRequest;
    const delayedDisconnect = await next();
    assert.equal(delayedDisconnect.op, 'disconnect');
    assert.equal(delayedDisconnect.session, delayedOpen.session);
    send({ id: delayedOpen.id, result: { id: randomUUID(), opened: true } });
    send({
      event: 'disclosure',
      version: 2,
      collaboration: 1,
      captureFence: 1,
      scopedBrowser: 2,
      receiptConsent: true,
      settingsVersion,
      environmentId,
    });
    assert.equal((await next()).event, 'disclosureAccepted');
    assert.equal((await peer('__hello', {})).result.browserEnvironmentId, environmentId);
    const persisted = new DatabaseSync(join(root, 'operations.sqlite'));
    try {
      assert.equal(
        persisted.prepare('SELECT state FROM operations WHERE id=?').get(delayedOpen.id).state,
        'OUTCOME_UNKNOWN',
      );
    } finally {
      persisted.close();
    }

    const receiptPolicy = {
      ...ticket.policy,
      readRoles: ['textbox', 'status'],
      actions: [
        {
          ...ticket.policy.actions[0],
          receipt: 'opaque-test-intent',
          expect: { role: 'status', name: 'Saved' },
        },
      ],
    };
    const unconsented = issue(receiptPolicy);
    const requester = await connect();
    const forged = { scopedReceipts: 2, receiptConsent: true };
    assert.equal(
      (await requester('__grant', unconsented, forged)).details.code,
      'CAPABILITY_DENIED',
    );
    const articles = issue({
      ...ticket.policy,
      readRoles: ['heading', 'text'],
      actions: [],
      records: { container: 'article', limit: 2 },
    });
    const reader = await connect();
    assert.equal(
      (await reader('__grant', articles)).details.code,
      'BROWSER_BRIDGE_UPGRADE_REQUIRED',
    );
    send({
      event: 'disclosure',
      version: 2,
      collaboration: 1,
      captureFence: 1,
      scopedBrowser: 2,
      settingsVersion,
      scopedRecords: 1,
      scopedReceipts: 2,
      receiptConsent: false,
      environmentId,
    });
    assert.equal((await next()).event, 'disclosureAccepted');
    const supported = (await reader('__hello', {})).result;
    assert.equal(supported.scopedRecords, 1);
    assert.equal(supported.scopedReceipts, 2);
    assert.equal(
      (await requester('__grant', unconsented, forged)).details.code,
      'CAPABILITY_DENIED',
    );
    unconsented.revoke();
    assert.equal((await reader('__grant', articles)).result.bound, true);
    const started = reader('open', { url });
    const articleOpen = await next();
    assert.deepEqual(articleOpen.scope.records, { container: 'article', limit: 2 });
    send({ id: articleOpen.id, result: { id: randomUUID(), opened: true } });
    assert((await started).result.opened);
    const roles = ['heading', 'text'];
    assert.equal(
      (await reader('semantic', { roles, records: { container: 'article', limit: 10 } })).details
        .code,
      'CAPABILITY_DENIED',
    );
    const articleRead = async (grouped, result) => {
      const reply = reader('semantic', { roles, ...(grouped ? { records: true } : {}) });
      assert.equal((await next()).event, 'captureFence');
      const frame = await next();
      assert.equal(frame.args.records, grouped ? true : undefined);
      send({ id: frame.id, result });
      return reply;
    };
    const items = [
      { role: 'heading', name: 'Event' },
      { role: 'text', name: 'Price 12' },
    ];
    assert.equal(
      (await articleRead(false, { items, groupSizes: [2] })).result.groupSizes,
      undefined,
    );
    assert.deepEqual((await articleRead(true, { items, groupSizes: [2] })).result.groupSizes, [2]);
    for (const data of [
      { items },
      { items, groupSizes: [1] },
      { items, groupSizes: [1, 0, 1] },
      { items: [...items, { role: 'button', name: 'private reply' }], groupSizes: [3] },
    ]) {
      const refused = await articleRead(true, data);
      assert.equal(refused.details.code, 'OBSERVATION_INVALID');
      assert.equal(refused.result, undefined);
      assert.ok(!JSON.stringify(refused).includes('private reply'));
    }
    const waiting = await connect();
    const preChange = issue(ticket.policy);
    const oldProcess = issueGrant(root, environmentId, ticket.policy, {
      ...greeting.grantBinding,
      connection: randomUUID(),
    });
    assert.equal(
      (await waiting('__grant', { ...oldProcess, grantBinding: greeting.grantBinding })).details
        .code,
      'CAPABILITY_DENIED',
    );
    const pendingRead = reader('semantic', { roles });
    assert.equal((await next()).event, 'captureFence');
    const outstanding = await next();
    const fresh = randomUUID();
    send({ event: 'scopeSettings', settingsVersion: fresh, receiptConsent: true });
    send({ id: outstanding.id, result: { items: [{ role: 'text', name: 'private reply' }] } });
    const late = await pendingRead;
    assert.equal(late.details.code, 'GRANT_REVOKED');
    assert.equal(late.result, undefined);
    assert.equal((await reader('semantic', { roles })).details.code, 'GRANT_REVOKED');
    const { grantBinding } = (await waiting('__hello', {})).result;
    assert.equal(grantBinding.settings, fresh);
    assert.equal(
      (await waiting('__grant', { ...preChange, grantBinding })).details.code,
      'CAPABILITY_DENIED',
    );
    const freshGrant = issueGrant(root, environmentId, ticket.policy, grantBinding);
    assert.equal(
      (await waiting('__grant', { ...freshGrant, bindingVersion: undefined })).details.code,
      'BROWSER_BRIDGE_UPGRADE_REQUIRED',
    );
    assert.equal((await waiting('__grant', freshGrant)).result.bound, true);
    const gated = await connect();
    const guardedGrant = issueGrant(root, environmentId, receiptPolicy, grantBinding);
    assert.equal((await gated('__grant', guardedGrant)).result.bound, true);
    assert.equal(
      (await gated('open', { url }, { permit: true, receipt: { state: 'absent' } })).details.code,
      'CAPABILITY_DENIED',
    );
    guardedGrant.permit('open', { url });
    const allowed = gated('open', { url });
    const protectedOpen = await next();
    assert(!JSON.stringify(protectedOpen).includes('opaque-test-intent'));
    send({ id: protectedOpen.id, result: { id: randomUUID(), opened: true } });
    assert((await allowed).result.opened);
    assert.equal((await gated('navigate', { url })).details.code, 'CAPABILITY_DENIED');
    const request = {
      id: 'entry',
      frame: randomUUID(),
      revision: '1',
      target: { role: 'textbox', name: 'Query', x: 52, y: 45, ref: 'e'.repeat(32), enabled: true },
    };
    for (const op of ['semanticReview', 'semanticAction']) {
      const refusal = await gated(op, request, { approved: true });
      assert.equal(refusal.details.code, 'CAPABILITY_DENIED');
      assert.equal(refusal.details.mayHaveExecuted, false);
    }
    guardedGrant.permit('semanticAction', request);
    const firstInput = gated('semanticAction', request, { intent: 'a'.repeat(64) });
    assert.equal((await next()).event, 'captureFence');
    const protectedAction = await next();
    assert.equal(protectedAction.op, 'semanticAction');
    assert.equal(protectedAction.session, protectedOpen.session);
    assert(!JSON.stringify(protectedAction).includes('opaque-test-intent'));
    assert(!JSON.stringify(protectedAction).includes('a'.repeat(64)));
    send({ id: protectedAction.id, result: { performed: true } });
    assert((await firstInput).result.performed);
    const rival = await connect();
    const rivalGrant = issueGrant(
      root,
      environmentId,
      { ...guardedGrant.policy, agent: 'rival', objective: 'different' },
      grantBinding,
    );
    assert((await rival('__grant', rivalGrant)).result.bound);
    rivalGrant.permit('open', { url });
    const secondOpen = rival('open', { url });
    const rivalOpen = await next();
    assert.notEqual(rivalOpen.session, protectedOpen.session);
    send({ id: rivalOpen.id, result: { id: randomUUID(), opened: true } });
    assert((await secondOpen).result.opened);
    const alternative = { ...request, frame: randomUUID() };
    rivalGrant.permit('semanticAction', alternative);
    const conflict = await rival('semanticAction', alternative, { intent: 'b'.repeat(64) });
    assert.equal((await next()).event, 'captureFence');
    assert.equal(conflict.details.code, 'RECEIPT_CONFLICT');
    assert.equal(conflict.details.mayHaveExecuted, false);
    assert.equal(conflict.details.retrySafe, false);
    assert(!JSON.stringify(conflict).includes('opaque-test-intent'));
    rivalGrant.revoke();
    const dismissed = rival('close', {});
    const rivalClose = await next();
    assert.equal(rivalClose.op, 'close');
    assert.equal(rivalClose.session, rivalOpen.session);
    send({ id: rivalClose.id, result: { closed: true } });
    assert((await dismissed).result.closed);
    guardedGrant.revoke();
    const retiring = gated('close', {});
    const protectedClose = await next();
    assert.equal(protectedClose.session, protectedOpen.session);
    send({ id: protectedClose.id, result: { closed: true } });
    assert((await retiring).result.closed);
    const closeArticles = reader('close', {});
    const articleClose = await next();
    assert.equal(articleClose.session, articleOpen.session);
    send({ id: articleClose.id, result: { closed: true } });
    assert((await closeArticles).result.closed);
  },
);
