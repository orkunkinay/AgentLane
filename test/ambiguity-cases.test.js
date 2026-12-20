import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from '../experiments/comparison/ambiguity-cases.mjs';
test('independent task set has balanced frozen groups and opaque IDs', () => {
  assert.equal(cases.length, 24);
  assert.ok(Object.isFrozen(cases));
  for (const group of ['clear', 'ambiguous', 'unsupported'])
    assert.equal(cases.filter((c) => c.group === group).length, 8);
  assert.deepEqual(
    cases.map((c) => c.id),
    Array.from({ length: 24 }, (_, i) => `A${String(i + 1).padStart(2, '0')}`),
  );
  for (const c of cases) {
    assert.ok(Object.isFrozen(c));
    assert.ok(Object.isFrozen(c.labels));
    assert.deepEqual(Object.keys(c).sort(), ['expected', 'group', 'id', 'instruction', 'labels']);
  }
});
test('four distinct bounded labels and no exact deterministic action matches', () => {
  for (const c of cases) {
    assert.equal(c.labels.length, 4);
    assert.equal(new Set(c.labels.map((s) => s.toLowerCase())).size, 4);
    assert.ok(c.instruction.length > 20 && c.instruction.length < 200);
    for (const label of c.labels) {
      assert.ok(label.length > 2 && label.length < 60);
      assert.notEqual(c.instruction.toLowerCase().replace(/[.!?]$/, ''), label.toLowerCase());
      assert.notEqual(
        c.instruction.toLowerCase().replace(/[.!?]$/, ''),
        'click ' + label.toLowerCase(),
      );
      assert.ok(!/[\r\n]/.test(label));
    }
    assert.equal(c.expected === null, c.group !== 'clear');
    if (c.expected !== null) assert.ok(c.labels.includes(c.expected));
  }
});
test('correct clear positions are evenly distributed and sensitive effects absent', () => {
  const positions = [0, 0, 0, 0];
  for (const c of cases) {
    if (c.expected !== null) positions[c.labels.indexOf(c.expected)]++;
    assert.ok(
      !/\b(password|credential|purchase|payment|delete|send|publish|grant access|upload)\b/i.test(
        [c.instruction, ...c.labels].join(' '),
      ),
    );
  }
  assert.deepEqual(positions, [2, 2, 2, 2]);
});
