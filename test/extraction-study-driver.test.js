import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectionSchema,
  validateSelection,
} from '../experiments/comparison/extraction-study-run.mjs';
test('driver selection schema limits IDs and explicit abstention', () => {
  const candidates = [{ id: 'i0', value: 'permitted' }];
  assert.deepEqual(selectionSchema(candidates).properties.location.enum, [null, 'i0']);
  assert.equal(validateSelection(candidates, { location: 'i0' }), 'permitted');
  assert.equal(validateSelection(candidates, { location: null }), null);
});
test('driver denies forged selection and unexpected output fields', () => {
  assert.throws(() => validateSelection([], { location: 'hidden' }), /SELECTION_DENIED/);
  assert.throws(
    () => validateSelection([], { location: null, extra: 'instruction' }),
    /SCHEMA_INVALID/,
  );
  assert.throws(() => validateSelection([], []), /SCHEMA_INVALID/);
});
