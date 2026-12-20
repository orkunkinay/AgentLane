import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { claimGrant, issueGrant } from './grant-fixture.js';
import { needsReview, policyFor } from '../src/platform/policy.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'grant-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const environment = randomUUID();
  const origin = 'https://catalog.invalid';
  const url = origin + '/start';
  const policy = {
    tenant: 'company',
    user: 'person',
    agent: 'collector',
    objective: 'test',
    readRoles: ['textbox', 'text', 'link'],
    origin,
    urls: [url],
    actions: [
      {
        id: 'fill',
        name: 'Query',
        role: 'textbox',
        mode: 'fill',
        value: 'private input',
        approval: 'routine',
      },
    ],
    expiresAt: Date.now() + 60000,
  };
  const action = {
    id: 'fill',
    frame: randomUUID(),
    revision: '1',
    target: { role: 'textbox', name: 'Query', enabled: true, x: 12, y: 18, ref: 'a'.repeat(32) },
  };
  const ticket = issueGrant(dir, environment, policy);
  return {
    dir,
    environment,
    ticket,
    policy,
    action,
    url,
    claim: () => claimGrant(dir, environment, ticket),
  };
}
const denied = (e) => e.details?.code === 'CAPABILITY_DENIED';
test('scroll authority is separate, parameter bounded and reserved before dispatch', (t) => {
  const f = fixture(t);
  const input = { frame: randomUUID(), revision: '1', direction: 'down' };
  const normal = f.claim();
  normal.allow('open', { url: f.url });
  assert.throws(() => normal.allow('semanticAction', input), denied);
  for (const maxScrolls of [0, -1, 1.5, true, 101])
    assert.throws(() => issueGrant(f.dir, f.environment, { ...f.policy, maxScrolls }));
  const ticket = issueGrant(f.dir, f.environment, { ...f.policy, actions: [], maxScrolls: 1 });
  const grant = claimGrant(f.dir, f.environment, ticket);
  assert.equal(grant.scope.scroll, true);
  assert.equal(grant.scope.pixels, false);
  grant.allow('open', { url: f.url });
  grant.allow('screenshot', {});
  assert.throws(() => grant.allow('scroll', input), denied);
  assert.throws(() => grant.allow('semanticAction', f.action), denied);
  for (const extra of [
    { delta: 100 },
    { target: f.action.target },
    { direction: 'left' },
    { frame: 'x' },
    { tabId: 1 },
    { review: false },
    { mode: 'click' },
  ])
    assert.throws(() => grant.allow('semanticAction', { ...input, ...extra }), denied);
  assert.throws(() => grant.allow('semanticReview', input), denied);
  assert.deepEqual(grant.allow('semanticAction', input), {
    ...input,
    mode: 'scroll',
    review: false,
  });
  assert.throws(() => grant.allow('semanticAction', { ...input, frame: randomUUID() }), denied);
  assert.throws(() => grant.allow('screenshot', {}), denied);
});
test('exact environment and immutable policy bind a ticket once across owners', (t) => {
  const { ticket, policy, dir, environment, claim } = fixture(t);
  assert.throws(() => claimGrant(dir, randomUUID(), ticket), denied);
  assert.throws(
    () => claimGrant(dir, environment, { ...ticket, policy: { ...policy, pixels: true } }),
    denied,
  );
  assert.throws(
    () => claimGrant(dir, environment, { ...ticket, policy: { ...policy, user: 'another' } }),
    denied,
  );
  const lease = claim();
  assert.throws(claim, denied);
  const path = join(dir, 'platform-grants');
  for (const name of readdirSync(path)) {
    const body = readFileSync(join(path, name), 'utf8');
    assert.match(body, /^[a-f0-9]{64}$/);
    assert(!body.includes(ticket.token));
  }
  ticket.revoke();
  assert.throws(lease.check, (e) => e.details?.code === 'GRANT_REVOKED');
  assert.doesNotThrow(() => lease.allow('close', {}));
  assert.throws(() => lease.allow('screenshot', {}));
  lease.cleanup();
  assert.throws(claim, denied);
  assert.deepEqual(readdirSync(path), []);
});
test('request cannot change target, mode, data, review, recipient or action count', (t) => {
  const { claim, url, action } = fixture(t);
  const { allow } = claim();
  assert.throws(() => allow('semantic', {}), denied);
  assert.throws(() => allow('open', { url, companionParent: {} }), denied);
  assert.throws(() => allow('open', { url: url + '?transfer' }), denied);
  allow('open', { url });
  for (const op of [
    '__resume',
    'type',
    'click',
    'eval',
    'attachBytes',
    'adopt',
    'workflowFill',
    'structure',
    'Page.navigate',
  ])
    assert.throws(() => allow(op, {}), denied);
  assert.throws(() => allow('screenshot', { allowLaneSelection: true }), denied);
  assert.throws(() => allow('semanticAction', { ...action, value: 'different' }), denied);
  assert.throws(() => allow('semanticAction', { ...action, review: false }), denied);
  assert.throws(
    () => allow('semanticAction', { ...action, target: { ...action.target, name: 'Pay' } }),
    denied,
  );
  assert.deepEqual(allow('semanticAction', action), {
    ...action,
    mode: 'fill',
    value: 'private input',
    review: false,
  });
  assert.throws(() => allow('semanticAction', action), denied);
});
test('private file permission, expiry, narrow URL and schema validation fail closed', (t) => {
  const { dir, policy, claim } = fixture(t);
  chmodSync(join(dir, 'platform-grants'), 0o755);
  assert.throws(claim, denied);
  for (const change of [
    { expiresAt: Date.now() - 100 },
    { origin: 'https://catalog.invalid:443' },
    { tenant: '*' },
    { urls: ['https://x@catalog.invalid/'] },
    { urls: ['https://other.invalid/'] },
    { urls: ['blob:https://catalog.invalid/id'] },
    { agent: 'bad/' },
    { models: [{ id: 'vision', roles: ['textbox'], vision: true }] },
    { actions: policy.actions.concat(policy.actions) },
    { unknown: true },
  ]) {
    assert.throws(
      () => policyFor({ ...policy, ...change }),
      (e) => e.details?.code === 'INVALID_GRANT',
    );
  }
  assert(needsReview({ name: 'Send message', approval: 'routine' }));
  assert(needsReview({ name: 'Continue' }));
  assert(!needsReview({ name: 'Continue', approval: 'routine' }));
});

test('the broker charges each action attempt against the shared step budget before dispatch', (t) => {
  const { dir, policy, environment, action, url } = fixture(t);
  const grant = issueGrant(dir, environment, {
    ...policy,
    actions: [
      { ...policy.actions[0], limit: 2 },
      { ...policy.actions[0], id: 'second', value: 'different', approval: 'required' },
    ],
    budgets: { steps: 1 },
  });
  const lease = claimGrant(dir, environment, grant);
  lease.allow('open', { url });
  const second = { ...action, id: 'second' };
  assert.equal(lease.allow('semanticReview', second).review, true);
  assert.equal(lease.allow('semanticAction', action).value, 'private input');
  const exhausted = (e) => e.details?.code === 'BUDGET_EXHAUSTED';
  assert.throws(() => lease.allow('semanticReview', second), exhausted);
  assert.throws(() => lease.allow('semanticAction', second), exhausted);
  assert.throws(() => lease.allow('semanticAction', action), exhausted);
  assert.doesNotThrow(() => lease.allow('semantic', {}));
  assert.doesNotThrow(() => lease.allow('close', {}));
});

test('retire crash remnants without unlocking a live ticket', (t) => {
  const { dir, claim, environment, policy } = fixture(t);
  const path = join(dir, 'platform-grants');
  const lease = claim();
  const old = (Date.now() - 27 * 3600000) / 1000;
  const filename = join(path, lease.scope.id);
  utimesSync(filename + '.used', old, old);
  const other = issueGrant(dir, environment, policy);
  assert.throws(claim, denied);
  lease.check();
  utimesSync(filename, old, old);
  const last = issueGrant(dir, environment, policy);
  other.revoke();
  last.revoke();
  assert.throws(lease.check);
  assert.deepEqual(readdirSync(path), []);
});
test('named links require an exact operator-declared destination', (t) => {
  const { policy, url } = fixture(t);
  const link = { id: 'detail', name: 'Read more', mode: 'click', role: 'link' };
  for (const destination of [undefined, url + '?changed', 'https://another.invalid/'])
    assert.throws(() => policyFor({ ...policy, actions: [{ ...link, destination }] }));
  assert.equal(
    policyFor({ ...policy, actions: [{ ...link, destination: url }] }).actions[0].destination,
    url,
  );
});
test('dynamic verification conditions remain within read scope and cannot override a fixed condition', (t) => {
  const f = fixture(t);
  const grant = issueGrant(f.dir, f.environment, {
    ...f.policy,
    readRoles: ['textbox', 'text'],
    actions: [{ ...f.policy.actions[0], limit: 2 }],
  });
  const lease = claimGrant(f.dir, f.environment, grant);
  lease.allow('open', { url: f.url });
  assert.throws(
    () => lease.allow('semanticAction', { ...f.action, expect: { role: 'status', name: 'Done' } }),
    denied,
  );
  const expect = { role: 'text', name: 'Done' };
  assert.deepEqual(lease.allow('semanticAction', { ...f.action, expect }).expect, expect);
  const fixedGrant = issueGrant(f.dir, f.environment, {
    ...f.policy,
    actions: [{ ...f.policy.actions[0], approval: 'required', expect }],
  });
  const fixed = claimGrant(f.dir, f.environment, fixedGrant);
  fixed.allow('open', { url: f.url });
  for (const op of ['semanticReview', 'semanticAction'])
    assert.throws(
      () => fixed.allow(op, { ...f.action, expect: { role: 'text', name: 'Changed' } }),
      denied,
    );
  assert.deepEqual(fixed.allow('semanticReview', { ...f.action, expect }).expect, expect);
  assert.deepEqual(fixed.allow('semanticAction', { ...f.action, expect }).expect, expect);
  assert.throws(() => fixed.allow('semanticAction', { ...f.action, expect }), denied);
});

test('navigation alone grants no labels and each model needs explicit nonempty role authority', (t) => {
  const { dir, environment, policy, url } = fixture(t);
  const minimal = { ...policy, readRoles: undefined, actions: [] };
  const grant = policyFor(minimal);
  assert.deepEqual(grant.readRoles, []);
  assert.deepEqual(policyFor(grant).readRoles, []);
  const lease = claimGrant(dir, environment, issueGrant(dir, environment, minimal));
  lease.allow('open', { url });
  for (const input of [{}, { roles: ['heading'] }])
    assert.throws(() => lease.allow('semantic', input));
  assert.throws(() => policyFor({ ...minimal, actions: policy.actions }));
  for (const roles of [undefined, [], ['textbox', 'textbox'], ['heading']])
    assert.throws(() => policyFor({ ...policy, models: [{ id: 'fixture', roles }] }));
  const normalized = policyFor({ ...policy, models: [{ id: 'fixture', roles: ['textbox'] }] });
  assert.deepEqual(normalized.models[0].roles, ['textbox']);
  assert(Object.isFrozen(normalized.models[0].roles));
});

function protectedGrant(t) {
  const f = fixture(t);
  f.ticket.revoke();
  const rule = {
    ...f.policy.actions[0],
    approval: 'required',
    expect: { role: 'text', name: 'Complete' },
    receipt: 'private-receipt-key',
  };
  const policy = { ...f.policy, maxScrolls: 1, actions: [rule] };
  const ticket = issueGrant(f.dir, f.environment, policy);
  const serialized = JSON.parse(JSON.stringify(ticket));
  const broker = claimGrant(f.dir, f.environment, serialized);
  const folder = join(f.dir, 'platform-grants');
  const permit = () =>
    join(
      folder,
      readdirSync(folder).find((x) => x.endsWith('.permit')),
    );
  return { ...f, rule, policy, ticket, broker, serialized, folder, permit };
}
test('a protected rule needs an unambiguous marker, one attempt and explicit review', (t) => {
  const { rule, policy } = protectedGrant(t);
  assert.equal(needsReview(rule), true);
  for (const change of [
    { receipt: '' },
    { receipt: 'https://untrusted.invalid' },
    { receipt: 123 },
    { expect: undefined },
    { limit: 2 },
    { approval: 'routine' },
  ])
    assert.throws(
      () => policyFor({ ...policy, actions: [{ ...rule, ...change }] }),
      (e) => e.details?.code === 'INVALID_GRANT',
    );
  const other = {
    ...rule,
    name: 'Query Two',
    id: 'other',
    receipt: 'different',
    expect: { role: 'text', name: 'Other' },
  };
  policyFor({ ...policy, actions: [rule, other] });
  for (const change of [
    { expect: rule.expect, receipt: undefined },
    { receipt: rule.receipt },
    { name: rule.name, value: 'other', receipt: undefined },
  ])
    assert.throws(() => policyFor({ ...policy, actions: [rule, { ...other, ...change }] }));
});
test('a serialized client cannot mint, replay or redirect a protected input authorization', (t) => {
  const { ticket, serialized, broker, action, url, permit, rule } = protectedGrant(t);
  assert.equal(serialized.permit, undefined);
  assert(!JSON.stringify(broker.scope).includes(rule.receipt));
  assert.throws(() => broker.allow('open', { url }), denied);
  const withdraw = ticket.permit('open', { url });
  assert.match(readFileSync(permit(), 'utf8'), /^[a-f0-9]{64}$/);
  broker.allow('open', { url });
  withdraw();
  assert.throws(() => broker.allow('navigate', { url }), denied);
  assert.throws(() => broker.allow('semanticReview', action), denied);
  assert.throws(() => broker.allow('semanticAction', action), denied);
  assert.throws(
    () =>
      broker.allow('semanticAction', {
        direction: 'down',
        frame: action.frame,
        revision: action.revision,
      }),
    denied,
  );
  broker.allow('semantic', { roles: ['text'] });
  ticket.permit('semanticReview', action);
  assert.throws(() => broker.allow('semanticAction', action), denied);
  const review = broker.allow('semanticReview', action);
  assert.equal(review.review, true);
  assert(!Object.hasOwn(review, 'receipt'));
  assert.throws(() => broker.allow('semanticReview', action), denied);
  ticket.permit('semanticAction', action);
  assert.throws(() => ticket.permit('semanticAction', action), denied);
  for (const altered of [
    { frame: randomUUID() },
    { revision: '2' },
    { target: { ...action.target, x: 13 } },
    { target: { ...action.target, ref: 'b'.repeat(32) } },
    { expect: rule.expect },
    { review: false },
  ])
    assert.throws(() => broker.allow('semanticAction', { ...action, ...altered }), denied);
  const result = broker.allow('semanticAction', action);
  assert.equal(result.review, true);
  assert.equal(result.value, rule.value);
  assert.deepEqual(result.expect, rule.expect);
  assert(!Object.hasOwn(result, 'receipt'));
  assert.throws(() => broker.allow('semanticAction', action), denied);
  assert.throws(() => broker.allow('navigate', { url }), denied);
  assert.throws(() => broker.allow('semanticReview', action), denied);
});
test('protected permits are fresh, private and invalid after withdrawal or revocation', (t) => {
  const { ticket, broker, folder, permit, url } = protectedGrant(t);
  for (const change of [
    (path) => utimesSync(path, new Date(0), new Date(0)),
    (path) => utimesSync(path, new Date(Date.now() + 30000), new Date(Date.now() + 30000)),
    (path) => chmodSync(path, 0o644),
  ]) {
    const withdraw = ticket.permit('open', { url });
    change(permit());
    assert.throws(() => broker.allow('open', { url }), denied);
    withdraw();
    assert.throws(() => broker.allow('open', { url }), denied);
  }
  ticket.permit('open', { url });
  ticket.revoke();
  assert.throws(() => ticket.permit('open', { url }), denied);
  assert.throws(
    () => broker.allow('open', { url }),
    (e) => e.details?.code === 'GRANT_REVOKED',
  );
  broker.cleanup();
  assert.deepEqual(readdirSync(folder), []);
});

test('receipt reservations converge across grants but never across application boundaries', (t) => {
  const { dir, policy, environment, rule, broker, action } = protectedGrant(t);
  const baseline = broker.intentFor('semanticAction', action);
  assert.match(baseline, /^[a-f0-9]{64}$/);
  for (const op of ['semanticReview', 'open', 'semantic', 'close'])
    assert.equal(broker.intentFor(op, action), undefined);
  assert.equal(broker.intentFor('semanticAction', { direction: 'down' }), undefined);
  assert.equal(fixture(t).claim().intentFor('semanticAction', action), undefined);
  const intent = (changes, env = environment) => {
    const ticket = issueGrant(dir, env, { ...policy, ...changes });
    const fresh = claimGrant(dir, env, ticket);
    assert(!JSON.stringify(fresh.scope).includes(baseline));
    const result = fresh.intentFor('semanticAction', { id: ticket.policy.actions[0].id });
    fresh.cleanup();
    return result;
  };
  assert.equal(intent({}), baseline);
  assert.equal(
    intent({
      agent: 'second',
      objective: 'different',
      actions: [{ ...rule, id: 'other', name: 'Different' }],
    }),
    baseline,
  );
  assert.notEqual(intent({}, randomUUID()), baseline);
  for (const changes of [
    { tenant: 'another' },
    { user: 'other' },
    { origin: 'https://second.invalid', urls: ['https://second.invalid/start'] },
    { actions: [{ ...rule, receipt: 'other-intent' }] },
  ])
    assert.notEqual(intent(changes), baseline);
  assert.throws(() => broker.intentFor('semanticAction', { id: 'outside' }), denied);
});
