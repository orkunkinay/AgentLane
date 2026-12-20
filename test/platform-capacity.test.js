import test from 'node:test';
import assert from 'node:assert/strict';
// Importing the report classifier never executes the stdin-only container trial.
import { classifyCapacity } from '../deploy/worker/pool-capacity.mjs';
const normal = {
  capacity: 1,
  expected: 8,
  verified: 8,
  peak: 1,
  deadline: false,
  pressureEvents: 0,
  unknown: 0,
  failed: 0,
  telemetryComplete: true,
};
test('capacity report requires verified outcomes and actual overlap for the two-slot arm', () => {
  assert.equal(classifyCapacity(normal), 'verified');
  assert.equal(classifyCapacity({ ...normal, capacity: 2, peak: 2 }), 'verified');
  assert.equal(classifyCapacity({ ...normal, capacity: 2 }), 'capacity-not-realized');
});
test('pressure and missing telemetry cannot masquerade as qualified capacity', () => {
  assert.equal(
    classifyCapacity({ ...normal, capacity: 2, pressureEvents: 2 }),
    'pressure-constrained',
  );
  assert.equal(
    classifyCapacity({ ...normal, verified: 0, deadline: true, pressureEvents: 2 }),
    'pressure-constrained',
  );
  assert.equal(classifyCapacity({ ...normal, verified: 0, deadline: true }), 'incomplete');
  assert.equal(classifyCapacity({ ...normal, telemetryComplete: false }), 'telemetry-incomplete');
});
test('unknown or failed jobs take precedence over otherwise complete trial totals', () => {
  assert.equal(classifyCapacity({ ...normal, unknown: 1 }), 'failed');
  assert.equal(classifyCapacity({ ...normal, failed: 1 }), 'failed');
});
