import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scopedPlan,
  scopedValues,
  scopedRounds,
  createScopedOwner,
} from '../deploy/attention-test/scoped.mjs';
import { assertPrivateDisplay, attentionMode } from '../deploy/attention-test/guard.mjs';

test('the virtual display fixture accepts one explicit mode at a time', () => {
  assert.equal(attentionMode({}), 'BASELINE');
  for (const name of ['TAKEOVER', 'EDITING', 'SCOPED']) {
    const flag = 'AGENTLANE_ATTENTION_' + name;
    assert.equal(attentionMode({ [flag]: '1' }), name);
    assert.throws(() => attentionMode({ [flag]: 'yes' }));
    assert.throws(() =>
      attentionMode({
        [flag]: '1',
        AGENTLANE_ATTENTION_SCOPED: '1',
        AGENTLANE_ATTENTION_EDITING: '1',
      }),
    );
  }
});
import { policyFor, needsReview } from '../src/platform/policy.js';

test('mixed attention grant uses one exact fixture origin and twenty unique bounded deterministic rounds', () => {
  const origin = 'http://127.0.0.1:12345';
  const plan = scopedPlan(origin);
  const policy = policyFor(plan.policy);
  assert.equal(scopedRounds, 20);
  assert.equal(plan.values.length, 20);
  assert.equal(new Set(plan.values).size, 20);
  assert.deepEqual(plan.values, scopedValues());
  assert.deepEqual(policy.urls, [origin + '/scoped']);
  assert.equal(policy.origin, origin);
  assert.equal(policy.pixels, false);
  assert.deepEqual(policy.models, []);
  assert.deepEqual(policy.readRoles, ['textbox', 'button', 'status']);
  assert.equal(policy.actions.length, 21);
  assert.equal(policy.budgets.steps, 40);
  const fills = policy.actions.filter((rule) => rule.mode === 'fill');
  assert.equal(fills.length, 20);
  assert.deepEqual(
    fills.map((rule) => rule.value),
    plan.values,
  );
  assert(
    fills.every(
      (rule) => rule.role === 'textbox' && rule.name === 'Sample value' && rule.limit === 1,
    ),
  );
  const click = policy.actions.find((rule) => rule.id === 'record');
  assert.equal(click.mode, 'click');
  assert.equal(click.role, 'button');
  assert.equal(click.name, 'Record sample');
  assert.equal(click.limit, 20);
  assert(policy.actions.every((rule) => !needsReview(rule)));
  assert(!policy.actions.some((rule) => rule.name === 'Submit'));
});
test('mixed fixture plans reject broader origins and shortened workloads', () => {
  for (const origin of [
    'https://example.com',
    'http://localhost:12345',
    'http://127.0.0.1:12345/path',
    'http://user@127.0.0.1:12345',
  ])
    assert.throws(() => scopedPlan(origin));
  for (const count of [0, 2, 19, 21]) assert.throws(() => scopedValues(count));
});
let isPrivate = false;
try {
  assertPrivateDisplay();
  isPrivate = true;
} catch {}
test(
  'scoped browser setup refuses an ordinary host before accessing any browser object',
  { skip: isPrivate },
  async () => {
    const rig = new Proxy(
      {},
      {
        get() {
          assert.fail('The browser object must remain untouched');
        },
      },
    );
    await assert.rejects(
      createScopedOwner(rig, 'http://127.0.0.1:12345'),
      /dedicated non-root private-display container/,
    );
  },
);
