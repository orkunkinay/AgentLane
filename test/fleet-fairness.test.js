import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fleet } from '../src/platform/fleet.js';

function fixture(t, capacity = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'al-claims-'));
  const args = [join(dir, 'jobs'), 'tenant', 'b'.repeat(64)];
  const fleet = Fleet.init(...args, { capacity, leaseMs: 120000 });
  const peer = new Fleet(...args);
  t.after(() => {
    peer.close();
    fleet.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const submit = (id, cost = 1, resources = [], more = {}) =>
    fleet.submit({ id, payload: {}, cost, resources, timeoutMs: 120000, ...more });
  const claim = (limit = capacity) => peer.claim({ workerId: 'worker', capacity: limit });
  const age = (id) => fleet.db.prepare('UPDATE jobs SET created=created-35000 WHERE id=?').run(id);
  return { fleet, submit, claim, age };
}

test('staggered work may fill idle slots until an older feasible job needs the entire budget', (t) => {
  const { fleet, submit, claim, age } = fixture(t);
  submit('live');
  const live = claim();
  submit('large', 3);
  submit('small');
  submit('later');
  const backfill = claim();
  assert.equal(backfill.id, 'small');
  age('large');
  assert.equal(claim(), null);
  fleet.finish(backfill, 'succeeded');
  assert.equal(claim(), null);
  fleet.finish(live, 'succeeded');
  assert.equal(claim().id, 'large');
  assert.equal(claim(), null);
  assert.equal(fleet.stats().activeCost, 3);
});

test('a single conflicting holder contributes its cost once and an independent spare slot stays usable', (t) => {
  const { fleet, submit, claim, age } = fixture(t, 4);
  submit('live', 1, ['a', 'b']);
  const live = claim();
  submit('large', 3, ['a', 'b', 'c']);
  age('large');
  submit('blocksC', 1, ['c']);
  submit('oversized', 2, ['unused']);
  submit('spare', 1, ['other']);
  assert.equal(claim().id, 'spare');
  assert.equal(claim(), null);
  fleet.finish(live, 'succeeded');
  assert.equal(claim().id, 'large');
  assert.equal(fleet.stats().activeCost, 4);
});

test('independent work survives an unknown reservation and an unresolved prerequisite', (t) => {
  const { fleet, submit, claim, age } = fixture(t);
  submit('uncertain', 1, ['a']);
  const live = claim();
  fleet.dispatched(live);
  fleet.finish(live, 'unknown');
  submit('large', 3);
  submit('locked', 1, ['a']);
  submit('dependent', 2, [], { dependencies: ['locked'] });
  for (const id of ['large', 'locked', 'dependent']) age(id);
  submit('peer', 2, ['b']);
  assert.equal(claim().id, 'peer');
  assert.equal(claim(), null);
  assert.equal(fleet.status('uncertain').state, 'unknown');
  assert.equal(fleet.stats().activeCost, 3);
});

test('when a blocking holder becomes uncertain its locks remain reserved and independent work resumes', (t) => {
  const { fleet, submit, claim, age } = fixture(t);
  submit('live', 1, ['a']);
  const live = claim();
  submit('large', 3, ['a']);
  age('large');
  submit('independent', 2, ['b']);
  assert.equal(claim(), null);
  fleet.dispatched(live);
  fleet.finish(live, 'unknown');
  assert.equal(claim().id, 'independent');
  assert.equal(fleet.status('large').state, 'queued');
});

test('the current capacity ceiling, cancellation and pause take precedence over aging', (t) => {
  const { fleet, submit, claim, age } = fixture(t);
  submit('large', 3);
  age('large');
  submit('short');
  submit('next');
  assert.equal(claim(2).id, 'short');
  assert.equal(claim(), null);
  fleet.control('cancel', { id: 'large' });
  assert.equal(claim().id, 'next');
  fleet.control('pause');
  assert.equal(claim(), null);
});

test('a higher priority may pass a newly protected job but cannot displace it forever', (t) => {
  const { fleet, submit, claim, age } = fixture(t);
  submit('live');
  const live = claim();
  submit('large', 3);
  age('large');
  submit('urgent', 1, [], { priority: 5 });
  const urgent = claim();
  assert.equal(urgent.id, 'urgent');
  fleet.finish(urgent, 'succeeded');
  fleet.db.prepare("UPDATE jobs SET created=created-300000 WHERE id='large'").run();
  submit('new', 1, [], { priority: 5 });
  assert.equal(claim(), null);
  fleet.finish(live, 'succeeded');
  assert.equal(claim().id, 'large');
});
