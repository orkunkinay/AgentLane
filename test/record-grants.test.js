import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { policyFor } from '../src/platform/policy.js';
import { issueGrant, claimGrant } from '../src/platform/grants.js';
import { executionSession } from '../src/platform/session.js';
import { operationInput } from '../src/platform/catalog.js';
import { readSemantic } from '../extension/scoped.js';

const origin = 'https://listings.invalid';
const url = origin + '/events';
const records = { container: 'article', limit: 2 };
const policy = {
  tenant: 'test',
  user: 'owner',
  agent: 'reader',
  objective: 'check',
  origin,
  urls: [url],
  readRoles: ['heading', 'text', 'button'],
  expiresAt: Date.now() + 120000,
};
const fields = [
  { name: 'title', role: 'heading', type: 'string' },
  { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  { name: 'price', role: 'text', type: 'number', prefix: 'Price' },
];
const item = (role, name) => ({
  role,
  name,
  ref: randomBytes(16).toString('hex'),
  enabled: true,
  x: 1,
  y: 1,
});
function observation() {
  return {
    origin,
    revision: 'one',
    truncated: false,
    groupSizes: [3, 3],
    items: [
      item('heading', 'Matinee'),
      item('text', 'Venue East Hall'),
      item('text', 'Price 8'),
      item('heading', 'Matinee'),
      item('text', 'Price 16'),
      item('text', 'Venue West Hall'),
    ],
  };
}
test('a record projection needs an explicit frozen grant and a heading plus data roles', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'al-records-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = randomUUID();
  const bind = (source) => {
    const lease = claimGrant(root, env, issueGrant(root, env, source));
    lease.allow('open', { url });
    return lease;
  };
  assert.equal(Object.hasOwn(policyFor(policy), 'records'), false);
  const regular = bind(policy);
  const args = { roles: ['heading', 'text'], records: true };
  assert.throws(() => regular.allow('semantic', args));
  for (const records of [
    null,
    { container: 'article', limit: 0 },
    { container: 'article', limit: 17 },
    { container: 'article', limit: 2, selector: '.card' },
    { container: 'li', limit: 1 },
  ]) {
    assert.throws(() => policyFor({ ...policy, records }));
  }
  for (const readRoles of [['text'], ['heading'], ['heading', 'button']]) {
    assert.throws(() => policyFor({ ...policy, records, readRoles }));
  }
  const lease = bind({ ...policy, records });
  assert.ok(Object.isFrozen(lease.scope.records));
  assert.deepEqual(lease.allow('semantic', args), args);
  assert.deepEqual(lease.allow('semantic', {}), { roles: policy.readRoles });
  for (const invalid of [
    { ...args, records },
    { ...args, records: false },
    { ...args, roles: ['heading'] },
    { ...args, roles: ['heading', 'button'] },
    { ...args, roles: ['heading', 'status'] },
    { ...args, roles: ['heading', 'text', 'button'] },
    { ...args, limit: 14 },
  ])
    assert.throws(() => lease.allow('semantic', invalid));
  assert.deepEqual(operationInput('collectRecords', { fields }), { fields });
  assert.throws(() => operationInput('collectRecords', { fields, records }));
  assert.throws(() =>
    operationInput('collectRecords', { fields: fields.map(({ prefix, ...rest }) => rest) }),
  );
});

test('browser world receives only the operator bound, and mixed roles fail the whole projection', async () => {
  const owner = {
    session: 's',
    surfaceId: 'surface',
    navigationRevision: 1,
    controlEpoch: 0,
    scope: policy,
  };
  let actual,
    reply = observation(),
    checks = 0;
  const lane = {
    assertLane: async () => checks++,
    owned: async () => checks++,
    assertOwner: () => checks++,
    command: async (_, method, args) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f', url } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      actual = args.arguments[0].value;
      return { result: { value: reply } };
    },
  };
  const request = { mode: 'read', roles: ['heading', 'text'], records: true };
  const read = (options) => readSemantic(lane, owner, options, 1);
  await assert.rejects(read(request));
  owner.scope = { ...policy, records };
  await assert.rejects(read({ ...request, records: { container: 'article', limit: 4 } }));
  await assert.rejects(read({ ...request, roles: ['heading', 'button'] }));
  assert.equal(actual, undefined);
  assert.deepEqual((await read(request)).groupSizes, [3, 3]);
  assert.deepEqual(actual, { ...request, records, origin, url });
  assert.ok(checks >= 3);
  assert.equal((await read({ mode: 'read', roles: request.roles })).groupSizes, undefined);
  reply.items[1].role = 'button';
  await assert.rejects(read(request));
  reply = observation();
  reply.groupSizes = [1, 2, 3];
  await assert.rejects(read(request));
});

test('SDK requests exactly its recipe roles, rejects truncated or misaligned evidence and never infers', async (t) => {
  const seen = [],
    events = [];
  let current = observation();
  const start = async (source) => {
    const session = executionSession({
      boundary: 'fixture',
      policy: source,
      onEvent: (event) => events.push(event),
      backend: {
        open: async () => {},
        close: async () => {},
        read: async (ctx) => {
          seen.push(ctx);
          return current;
        },
      },
    });
    t.after(() => session.close());
    await session.open();
    return session;
  };
  const ungranted = await start(policy);
  await assert.rejects(ungranted.collectRecords(fields), { code: 'CAPABILITY_DENIED' });
  const session = await start({ ...policy, records });
  await assert.rejects(session.collectRecords(fields.slice(1)), { code: 'INVALID_REQUEST' });
  await assert.rejects(
    session.collectRecords([
      ...fields,
      { name: 'extra', role: 'status', type: 'string', prefix: 'Extra' },
    ]),
    { code: 'CAPABILITY_DENIED' },
  );
  assert.equal(seen.length, 0);
  const found = await session.collectRecords(fields);
  assert.deepEqual(JSON.parse(JSON.stringify(found)), {
    extent: 'viewport',
    records: [
      { title: 'Matinee', venue: 'East Hall', price: 8 },
      { title: 'Matinee', venue: 'West Hall', price: 16 },
    ],
  });
  assert.ok(Object.isFrozen(found.records[0]));
  assert.deepEqual(seen[0].records, records);
  assert.deepEqual(seen[0].readRoles, ['heading', 'text']);
  assert.equal(seen.length, 1);
  assert.ok(!JSON.stringify(events).includes('East Hall'));
  current.truncated = true;
  await assert.rejects(session.collectRecords(fields), { code: 'FIELD_NOT_READY' });
  current = observation();
  current.items.splice(1, 1);
  current.groupSizes = [2, 3];
  await assert.rejects(session.collectRecords(fields), { code: 'FIELD_NOT_READY' });
  current = observation();
  current.items[2].role = 'button';
  await assert.rejects(session.collectRecords(fields), { code: 'OBSERVATION_INVALID' });
  current = observation();
  const regular = await session.inspect();
  assert.equal(seen.at(-1).records, undefined);
  assert.equal(regular.groupSizes, undefined);
  assert.equal(session.stats().inference.calls, 0);
});
