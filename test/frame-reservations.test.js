import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameReservations } from '../experiments/benchmark/frame-reservations.mjs';

test('the reservation fixture returns expired credit before admitting another command', (t) => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const owner = {};
  const peer = {};
  const events = [];
  const admissions = [];
  const firewall = {
    heldCredits: 0,
    budget: 10,
    owners: new Map([
      [owner, { units: 10 }],
      [peer, { units: 10 }],
    ]),
    suspension() {},
    require(op, { owner, extraCost, prepaid }) {
      const cost = (op === 'screenshot' ? 2 : 1) + extraCost - Number(prepaid);
      admissions.push({ held: this.heldCredits, prepaid });
      this.budget -= cost;
      this.owners.get(owner).units -= cost;
    },
  };
  const reservations = frameReservations(firewall, (event) => events.push(event));
  t.after(() => {
    reservations.disconnect(owner);
    reservations.disconnect(peer);
  });

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  reservations.screenshot(owner, 'frame');
  now += 1500; // Make the deadline due without giving the timer callback a turn.
  reservations.admit({ op: 'click', args: { frame: 'frame' } }, owner, 'session', true);
  assert.deepEqual(events, ['reserved', 'expired']);
  assert.deepEqual(admissions.at(-1), { held: 0, prepaid: false });

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  now += 30000; // The browser has yet to acknowledge its screenshot.
  reservations.admit({ op: 'click' }, peer, 'peer-session', true);
  assert.deepEqual(events.slice(-2), ['reserved', 'captureTimedOut']);
  assert.deepEqual(admissions.at(-1), { held: 0, prepaid: false });
  reservations.screenshot(owner, 'late-frame');
  assert.equal(reservations.has(owner), false);
  assert.equal(firewall.budget, 4);
  assert.equal(firewall.owners.get(owner).units, 5);

  reservations.admit({ op: 'screenshot' }, owner, 'session', true);
  now += 30000;
  reservations.screenshot(owner, 'late-frame');
  assert.deepEqual(events.slice(-2), ['reserved', 'captureTimedOut']);
  assert.equal(reservations.has(owner), false);
});
