import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameReservations } from '../experiments/benchmark/frame-reservations.mjs';

function admissionFixture(owners) {
  const admissions = [];
  const firewall = {
    heldCredits: 0,
    budget: 10,
    owners: new Map(owners.map((owner) => [owner, { units: 10 }])),
    suspension() {},
    require(op, { owner, extraCost, prepaid }) {
      const cost = (op === 'screenshot' ? 2 : 1) + extraCost - Number(prepaid);
      admissions.push({ held: this.heldCredits, prepaid, extraCost });
      this.budget -= cost;
      this.owners.get(owner).units -= cost;
    },
  };
  return { firewall, admissions };
}

test('the reservation fixture returns expired credit before admitting another command', (t) => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const owner = {};
  const peer = {};
  const events = [];
  const { firewall, admissions } = admissionFixture([owner, peer]);
  const reservations = frameReservations(firewall, (event) => events.push(event));
  t.after(() => {
    reservations.disconnect(owner);
    reservations.disconnect(peer);
  });

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  assert.equal(reservations.screenshot(owner, 'frame'), true);
  now += 1500; // Make the deadline due without giving the timer callback a turn.
  reservations.admit({ op: 'click', args: { frame: 'frame' } }, owner, 'session', true);
  assert.deepEqual(events, ['reserved', 'expired']);
  assert.deepEqual(admissions.at(-1), { held: 0, prepaid: false, extraCost: 0 });

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  now += 30000; // The browser has yet to acknowledge its screenshot.
  reservations.admit({ op: 'click' }, peer, 'peer-session', true);
  assert.deepEqual(events.slice(-2), ['reserved', 'captureTimedOut']);
  assert.deepEqual(admissions.at(-1), { held: 0, prepaid: false, extraCost: 0 });
  assert.equal(reservations.screenshot(owner, 'late-frame'), false);
  assert.equal(reservations.has(owner), false);
  assert.equal(firewall.budget, 4);
  assert.equal(firewall.owners.get(owner).units, 5);

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  now += 30000;
  assert.equal(reservations.screenshot(owner, 'late-frame'), false);
  assert.deepEqual(events.slice(-2), ['reserved', 'captureTimedOut']);
  assert.equal(reservations.has(owner), false);
});

test('a capacity-skipped capture and its input both pay the ordinary cost', (t) => {
  const owner = {};
  const peer = {};
  const events = [];
  const { firewall, admissions } = admissionFixture([owner, peer]);
  const reservations = frameReservations(firewall, (event) => events.push(event), {
    selective: true,
    maxHeldCredits: 1,
  });
  t.after(() => reservations.disconnect(owner));
  const hinted = { op: 'screenshot', args: { benchmarkReserveInput: true } };

  reservations.admit(hinted, owner, 'owner', true);
  reservations.screenshot(owner, 'frame');
  reservations.admit(hinted, peer, 'peer', true);
  assert.equal(reservations.screenshot(peer, 'peer-frame'), false);
  assert.equal(reservations.has(peer), false);
  assert.deepEqual(admissions.at(-1), { held: 1, prepaid: false, extraCost: 0 });
  reservations.admit({ op: 'click', args: { frame: 'peer-frame' } }, peer, 'peer', true);
  assert.deepEqual(admissions.at(-1), { held: 1, prepaid: false, extraCost: 0 });
  reservations.admit({ op: 'click', args: { frame: 'frame' } }, owner, 'owner', true);
  assert.deepEqual(admissions.at(-1), { held: 1, prepaid: true, extraCost: 0 });
  assert.deepEqual(events, ['reserved', 'capacitySkipped', 'used']);
  assert.equal(firewall.budget, 4);
});
