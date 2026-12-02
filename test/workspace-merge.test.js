import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeText } from '../src/workspace-merge.js';
test('three-way review preserves independent human and agent changes including final newline state', () => {
  assert.equal(mergeText('human\nb\nc\nd', 'a\nb\nc\nd', 'a\nb\nc\nagent'), 'human\nb\nc\nagent');
  assert.equal(mergeText('x\n', 'x\n', 'x\n'), 'x\n');
  assert.throws(() => mergeText('human', 'initial', 'agent'), /overlap/);
  assert.throws(() => mergeText('too long'.repeat(20000), 'a', 'a'), /65536/);
});
