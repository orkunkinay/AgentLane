import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRecords, validateRecordFields, recordResult } from '../src/platform/fields.js';
const origin = 'https://records.invalid';
const fields = [
  { name: 'event', role: 'heading', type: 'string' },
  { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  { name: 'price', role: 'text', type: 'number', prefix: 'Price' },
];
const records = { container: 'article', limit: 2 };
function evidence() {
  return {
    origin,
    truncated: false,
    groupSizes: [3, 3],
    items: [
      ['heading', 'Jazz'],
      ['text', 'Venue North Hall'],
      ['text', 'Price 12'],
      ['heading', 'Jazz'],
      ['text', 'Venue South Hall'],
      ['text', 'Price 19'],
    ].map(([role, name], i) => ({ role, name, ref: (i + 1).toString(16).padStart(32, '0') })),
  };
}
test('article recipes are explicit, bounded, required and immutable', () => {
  assert(Object.isFrozen(validateRecords(records)));
  const clean = validateRecordFields(fields);
  assert(Object.isFrozen(clean));
  assert(clean.every(Object.isFrozen));
  for (const value of [
    { container: 'div', limit: 2 },
    { container: 'article', limit: 0 },
    { container: 'article', limit: 17 },
    { ...records, extra: true },
  ])
    assert.throws(() => validateRecords(value));
  for (const value of [
    fields.slice(1),
    fields.slice(0, 1),
    [...fields, { name: 'other', role: 'heading', type: 'string' }],
    fields.map((f, i) => (i === 0 ? { ...f, type: 'number' } : f)),
    fields.map((f, i) => (i === 1 ? { ...f, required: false } : f)),
    fields.map((f, i) => (i === 1 ? { ...f, index: 0 } : f)),
    fields.map((f, i) => (i === 1 ? { ...f, prefix: undefined } : f)),
    fields.map((f, i) => (i === 2 ? { ...f, prefix: 'Venue entrance' } : f)),
    fields.map((f, i) => (i === 2 ? { ...f, prefix: 'Venue' } : f)),
  ])
    assert.throws(() => validateRecordFields(value));
});
test('article fields remain associated across repeated titles and reordered labels', () => {
  const raw = evidence();
  [raw.items[1], raw.items[2]] = [raw.items[2], raw.items[1]];
  const result = recordResult(raw, fields, origin, records);
  assert.equal(result.extent, 'viewport');
  assert.deepEqual(
    result.records.map((r) => ({ ...r })),
    [
      { event: 'Jazz', venue: 'North Hall', price: 12 },
      { event: 'Jazz', venue: 'South Hall', price: 19 },
    ],
  );
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.records));
  assert(result.records.every(Object.isFrozen));
  assert(result.records.every((r) => Object.getPrototypeOf(r) === null));
  assert(Buffer.byteLength(JSON.stringify(result)) <= 65536);
});
test('malformed, incomplete and reused article evidence fails without a partial result', () => {
  const changes = [
    (r) => (r.origin = 'https://other.invalid'),
    (r) => (r.truncated = true),
    (r) => delete r.truncated,
    (r) => delete r.groupSizes,
    (r) => (r.groupSizes = []),
    (r) => (r.groupSizes = [0, 6]),
    (r) => (r.groupSizes = [2, 3]),
    (r) => (r.groupSizes = [2, 4]),
    (r) => (r.groupSizes = [3, 3, 1]),
    (r) => (r.items[3].ref = r.items[0].ref),
    (r) => (r.items[0].ref = 'foreign'),
    (r) => (r.items[0].name = ''),
    (r) => (r.items[1].name = 'Venue North\u200b Hall'),
    (r) => (r.items[1].role = 'textbox'),
    (r) => (r.items[1].name = 'Venue  North Hall'),
    (r) => (r.items[0].role = 'text'),
    (r) => (r.items[1].role = 'heading'),
    (r) => (r.items[2].name = 'Price 12%'),
    (r) => (r.items[2].name = 'Venue Side Hall'),
    (r) => (r.items[2].name = '12'),
  ];
  for (const change of changes) {
    const raw = evidence();
    change(raw);
    assert.throws(() => recordResult(raw, fields, origin, records), { code: 'FIELD_NOT_READY' });
  }
  assert.throws(
    () => recordResult(evidence(), fields, origin, { container: 'article', limit: 1 }),
    { code: 'FIELD_NOT_READY' },
  );
});
test('fields from another contiguous article cannot satisfy missing evidence', () => {
  const raw = evidence();
  raw.items[1].name = 'Unrelated text';
  assert.throws(() => recordResult(raw, fields, origin, records), { code: 'FIELD_NOT_READY' });
});
