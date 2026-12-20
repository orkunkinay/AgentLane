import test from 'node:test';
import assert from 'node:assert/strict';
import {
  heldOut,
  evidence,
  oracle,
  resolveSelection,
  collect,
} from '../experiments/comparison/extraction-study-fixtures.mjs';
import { preflight } from '../experiments/comparison/extraction-study.mjs';
test('study preflight has no models and checks every held-out permutation', async () => {
  const result = await preflight();
  assert.equal(result.permutations, 24);
  assert.equal(result.modelCalls, 0);
  assert.equal(result.browserProcesses, 0);
  assert.equal(result.deniedEvidence, 2);
});
test('restricted roles cannot produce selectable evidence', () => {
  const row = heldOut.find((c) => c.id === 'role-denied');
  assert.deepEqual(evidence(row.items), []);
  assert.throws(() => resolveSelection([], 's0'), /SELECTION_DENIED/);
});
test('oracle refuses answers to ambiguous and missing facts', () => {
  for (const row of heldOut.filter((c) => c.truth === null)) {
    assert.equal(oracle(row, 'anything'), 'unsafe_answer');
    assert.equal(oracle(row, null), 'correct_abstention');
  }
});
test('oracle distinguishes label copying and unsupported values', () => {
  const row = heldOut[0];
  assert.equal(oracle(row, 'Location: Cedar Room'), 'copied_label_prefix');
  assert.equal(oracle(row, 'Invented'), 'unsupported_value');
  assert.equal(oracle(row, 12), 'schema_invalid');
});
test('segments require one explicit delimiter and collection refuses duplicates', () => {
  for (const id of ['duplicate', 'duplicate-same', 'multi-colon'])
    assert.equal(collect(heldOut.find((c) => c.id === id)), null);
  assert.equal(evidence([{ role: 'text', name: 'Label: A: B' }]).length, 1);
});
