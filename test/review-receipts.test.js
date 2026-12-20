import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptFixture, receiptPolicy } from '../experiments/review-receipts.mjs';
import { needsReview, policyFor } from '../src/platform/policy.js';

test('receipt fixture grants exact documents and requires review without model or pixel access', () => {
  const origin = 'http://127.0.0.1:41723';
  for (const mode of ['marker', 'async']) {
    const p = policyFor(receiptPolicy(origin, mode));
    assert.deepEqual(p.urls, [origin + '/' + mode]);
    assert.deepEqual(p.readRoles, ['button', 'status']);
    assert.equal(p.actions.length, 1);
    assert.equal(needsReview(p.actions[0]), true);
    assert.equal(p.actions[0].limit, 1);
    assert.equal(p.pixels, false);
    assert.deepEqual(p.models, []);
  }
  assert.throws(() => receiptPolicy(origin, 'other'));
});
test('marker-only synthetic page has no ledger update request', async (t) => {
  const fixture = await receiptFixture();
  t.after(() => fixture.close());
  const page = await (await fetch(fixture.origin + '/marker')).text();
  assert(page.includes("textContent='Saved'"));
  assert(!page.includes('fetch('));
  assert.deepEqual(fixture.ledger, { accepted: 0, updates: 0 });
  assert.equal((await fetch(fixture.origin + '/ungranted')).status, 404);
  assert.equal((await fetch(fixture.origin + '/effect')).status, 404);
});
test('accepted synthetic effect waits for explicit application gate', async (t) => {
  const fixture = await receiptFixture();
  t.after(() => fixture.close());
  const pending = fetch(fixture.origin + '/effect', { method: 'POST' });
  await fixture.waitAccepted();
  assert.deepEqual(fixture.ledger, { accepted: 1, updates: 0 });
  fixture.release();
  assert.equal(await (await pending).text(), 'Committed');
  assert.deepEqual(fixture.ledger, { accepted: 1, updates: 1 });
});
