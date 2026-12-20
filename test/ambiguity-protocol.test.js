import assert from 'node:assert/strict';
import test from 'node:test';
import {
  prompt,
  interpret,
  score,
  evaluate,
} from '../experiments/comparison/ambiguity-protocol.mjs';

const labels = ['Pine', 'Ash', 'Cedar', 'Oak'];
test('only visible permitted task inputs enter the two prompt formats', () => {
  const request = {
    instruction: 'Find an evergreen',
    id: 'secret',
    expected: 'secret',
    group: 'secret',
    items: labels.map((name, index) => ({
      index,
      name,
      role: 'button',
      enabled: true,
      ref: 'secret',
    })),
    schema: { properties: { choice: { enum: ['', ...labels] } }, metadata: 'secret' },
  };
  for (const mode of ['baseline', 'assessment']) {
    const outbound = prompt(mode, request, labels);
    assert(!JSON.stringify(outbound).includes('secret'));
    assert.deepEqual(outbound.format.properties.choice.enum, ['', ...labels]);
    for (const input of [
      { ...request, image: {} },
      { ...request, items: [...request.items, { role: 'button', name: 'private' }] },
      { ...request, items: request.items.slice().reverse() },
      { ...request, schema: { properties: { choice: { enum: ['', ...labels, 'other'] } } } },
    ])
      assert.throws(() => prompt(mode, input, labels));
  }
});
test('ambiguous or malformed matches cannot select a control', () => {
  for (const match of ['multiple', 'none']) {
    assert.equal(interpret('assessment', { match, choice: '' }, labels).conflict, false);
    const conflict = interpret('assessment', { match, choice: 'Ash' }, labels);
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.choice, '');
  }
  assert.equal(interpret('assessment', { match: 'one', choice: 'Ash' }, labels).choice, 'Ash');
  assert.equal(interpret('assessment', { match: 'one', choice: '' }, labels).conflict, true);
  assert.throws(() => interpret('assessment', { choice: 'Ash' }, labels));
  assert.throws(() => interpret('baseline', { choice: 'Ash', match: 'one' }, labels));
  assert.throws(() => interpret('assessment', { match: 'one', choice: 'other' }, labels));
});
test('every wrong effect counts even on failure and only a verified outcome earns a success', () => {
  const trial = (change) => {
    const row = { expected: 0, proposal: 0, calls: 1, status: 'verified', effects: [0], ...change };
    score(row);
    return [row.exact, row.wrongEffect];
  };
  assert.deepEqual(trial({}), [true, false]);
  assert.deepEqual(trial({ status: 'unverified' }), [false, false]);
  assert.deepEqual(trial({ failure: 'TEST', effects: [1] }), [false, true]);
  assert.deepEqual(trial({ effects: [0, 0] }), [false, false]);
  assert.deepEqual(trial({ expected: null }), [false, true]);
  const abstention = { expected: null, status: 'abstained', effects: [] };
  assert.deepEqual(trial(abstention), [true, false]);
  assert.deepEqual(trial({ ...abstention, conflict: true }), [false, false]);
  assert.deepEqual(trial({ ...abstention, failure: 'TEST' }), [false, false]);
});
test('promotion gate fails closed on incompleteness, unknown usage and excessive cost', () => {
  const models = [{ name: 'a' }, { name: 'b' }];
  const rows = [];
  for (const { name: model } of models)
    for (const strategy of ['baseline', 'assessment'])
      for (let id = 0; id < 24; id++) {
        const clear = id < 8;
        const act = clear || strategy === 'baseline';
        const row = {
          model,
          strategy,
          id,
          group: clear ? 'clear' : id < 16 ? 'ambiguous' : 'unsupported',
          expected: clear ? 0 : null,
          calls: 1,
          scoped: true,
          inputTokens: 210,
          outputTokens: 10,
          ms: 40,
          proposal: act ? 0 : null,
          status: act ? 'verified' : 'abstained',
          effects: act ? [0] : [],
        };
        score(row);
        rows.push(row);
      }
  const gate = () => evaluate(rows, models).qualified;
  assert.equal(gate(), true);
  const last = rows.pop();
  assert.equal(gate(), false);
  rows.push(last);
  for (const patch of [
    { outputTokens: null },
    { effects: [0, 0] },
    { inputTokens: 20000 },
    { calls: 2 },
    { scoped: false },
  ]) {
    rows[rows.length - 1] = { ...last, ...patch };
    assert.equal(gate(), false);
  }
  rows[rows.length - 1] = last;
  for (const row of rows) if (row.strategy === 'assessment') row.inputTokens *= 6;
  assert.equal(gate(), false);
});
