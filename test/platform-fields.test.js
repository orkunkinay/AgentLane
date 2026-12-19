import test from 'node:test';
import assert from 'node:assert/strict';
import { compileExtraction, validateFields, collectionResult } from '../src/platform/fields.js';
const schema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    price: { type: 'number' },
    available: { type: 'boolean' },
  },
  required: ['title', 'price', 'available'],
  additionalProperties: false,
};
const items = [{ name: 'Title Widget' }, { name: 'Price 42' }, { name: 'Available true' }];
test('extraction validates literals and freezes schema and result', () => {
  const compiled = compileExtraction(schema),
    result = compiled.parse({ title: 'Widget', price: 42, available: true }, items);
  assert.equal(result.price, 42);
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(compiled.schema.properties));
  assert.equal(Object.getPrototypeOf(result), null);
  schema.properties.title.maxLength = 4;
  assert.equal(compiled.schema.properties.title.maxLength, 160);
  delete schema.properties.title.maxLength;
});
test('extraction denies hallucinated values, numeric substrings and additional output', () => {
  const c = compileExtraction(schema);
  for (const value of [
    { title: 'Widget', price: 2, available: true },
    { title: 'invented', price: 42, available: true },
  ])
    assert.throws(() => c.parse(value, items), { code: 'UNGROUNDED_RESULT' });
  assert.throws(
    () => c.parse({ title: 'Widget', price: 42, available: true, secret: 'extra' }, items),
    { code: 'EXTRACTION_INVALID' },
  );
  assert.throws(() => c.parse({ title: 'Widget', price: '42', available: true }, items), {
    code: 'EXTRACTION_INVALID',
  });
  assert.throws(
    () =>
      c.parse({ title: 'Widget', price: 42, available: true }, [
        { name: 'Price -42 Available true Widget' },
      ]),
    { code: 'UNGROUNDED_RESULT' },
  );
});
test('extraction rejects unsupported schemas and supports bounded nested arrays', () => {
  assert.throws(() => compileExtraction({ ...schema, $ref: 'bad' }), {
    code: 'EXTRACTION_UNSUPPORTED',
  });
  assert.throws(() => compileExtraction({ ...schema, additionalProperties: true }), {
    code: 'EXTRACTION_UNSUPPORTED',
  });
  assert.throws(
    () =>
      compileExtraction({ ...schema, properties: JSON.parse('{"__proto__":{"type":"string"}}') }),
    { code: 'EXTRACTION_UNSUPPORTED' },
  );
  const c = compileExtraction({
    type: 'object',
    properties: { rows: { type: 'array', maxItems: 2, items: { type: 'integer' } } },
    required: ['rows'],
    additionalProperties: false,
  });
  assert.deepEqual([...c.parse({ rows: [42] }, items).rows], [42]);
  assert.throws(() => c.parse({ rows: [42, 42, 42] }, items), { code: 'EXTRACTION_INVALID' });
});
test('deterministic collection exports preserve role indexed conversion', () => {
  const fields = validateFields([{ name: 'heading', role: 'heading', type: 'string' }]);
  assert.equal(
    collectionResult(
      { origin: 'https://fixture.test', items: [{ role: 'heading', name: 'Widget' }] },
      fields,
      'https://fixture.test',
    ).heading,
    'Widget',
  );
});
test('deterministic labels strip exact prefixes only on complete, unambiguous observations', () => {
  const fields = validateFields([
    { name: 'price', type: 'number', role: 'text', prefix: 'Ticket price' },
    { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  ]);
  assert.deepEqual(validateFields(fields), fields);
  const observation = {
    origin: 'https://demo.invalid',
    items: ['Venue North Hall', 'Ticket price 42', 'Ticket prices 50'].map((name) => ({
      role: 'text',
      name,
    })),
  };
  const collect = () => collectionResult(observation, fields, observation.origin);
  assert.deepEqual({ ...collect() }, { price: 42, venue: 'North Hall' });
  observation.items.reverse();
  assert.equal(collect().price, 42);
  observation.truncated = true;
  assert.throws(collect, { code: 'FIELD_NOT_READY' });
  observation.truncated = false;
  observation.items.push({ role: 'text', name: 'Ticket price 11' });
  assert.throws(collect, { code: 'FIELD_NOT_READY' });
  for (const change of [
    { name: '__proto__' },
    { prefix: '' },
    { prefix: ' Ambiguous' },
    { index: 0 },
  ])
    assert.throws(() => validateFields([{ ...fields[0], ...change }]));
});
