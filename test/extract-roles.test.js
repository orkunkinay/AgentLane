import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { executionSession } from '../src/platform/session.js';
import { operationInput } from '../src/platform/catalog.js';
const schema = {
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value'],
  additionalProperties: false,
};
const usage = { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 };
async function fixture(
  t,
  {
    fallbackRoles = ['text', 'heading'],
    pixels = false,
    vision = false,
    firstInvalid = false,
  } = {},
) {
  const reads = [],
    calls = [];
  let captures = 0,
    gate;
  const items = ['text', 'heading'].map((role, i) => ({
    role,
    name: i ? 'Distractor' : 'Literal',
    ref: randomBytes(16).toString('hex'),
    x: 50,
    y: 50,
    enabled: true,
  }));
  const revision = randomUUID();
  const adapters = ['first', 'second'].map((id) => ({
    id,
    async infer(request) {
      calls.push({ id, ...request });
      return { output: { value: firstInvalid && id === 'first' ? 'Absent' : 'Literal' }, usage };
    },
  }));
  const backend = {
    async open() {},
    async close() {},
    async read(ctx) {
      reads.push([...ctx.readRoles]);
      if (gate) await gate;
      return {
        origin: 'https://fixture.invalid',
        revision,
        truncated: false,
        items: items.filter((i) => ctx.readRoles.includes(i.role)),
      };
    },
    async capture() {
      captures++;
      return { revision, frame: randomUUID(), data: 'iVBORw0KGgoAAA==' };
    },
  };
  const session = executionSession({
    backend,
    boundary: 'test',
    models: adapters,
    policy: {
      tenant: 't',
      user: 'u',
      agent: 'a',
      objective: 'o',
      origin: 'https://fixture.invalid',
      urls: ['https://fixture.invalid/'],
      actions: [],
      readRoles: ['text', 'heading'],
      pixels,
      models: [
        { id: 'first', roles: ['text', 'heading'], vision },
        { id: 'second', roles: fallbackRoles, vision },
      ],
      expiresAt: Date.now() + 30000,
    },
  });
  t.after(() => session.close());
  await session.open();
  return {
    session,
    reads,
    calls,
    captures: () => captures,
    pause(p) {
      gate = p;
    },
  };
}
test('matched scoped extraction retains accuracy while exposing fewer items', async (t) => {
  const f = await fixture(t);
  const full = await f.session.extract('Read literal', schema);
  const narrow = await f.session.extract('Read literal', schema, { roles: ['text'] });
  assert.deepEqual(narrow, full);
  assert.deepEqual(f.reads, [['text', 'heading'], ['text']]);
  assert.deepEqual(
    f.calls.map((c) => c.items.length),
    [2, 1],
  );
});
test('widening, malformed and unsupported options fail before observation', async (t) => {
  const f = await fixture(t);
  for (const options of [
    { roles: ['status'] },
    { roles: [] },
    { roles: ['text', 'text'] },
    { roles: ['cookie'] },
    { roles: 'text' },
    { roles: ['text'], selector: 'main' },
    null,
  ])
    await assert.rejects(f.session.extract('Read', schema, options));
  assert.equal(f.reads.length, 0);
  assert.equal(f.calls.length, 0);
});
test('every eligible fallback must authorize narrowed roles before observation', async (t) => {
  const f = await fixture(t, { fallbackRoles: ['heading'] });
  await assert.rejects(f.session.extract('Read', schema, { fallback: 'second', roles: ['text'] }), {
    code: 'MODEL_DENIED',
  });
  assert.equal(f.reads.length, 0);
  await f.session.extract('Read', schema, { fallback: 'second', roles: ['text'], retry: false });
  assert.equal(f.calls.length, 1);
});
test('fallback and literal grounding use only requested scope', async (t) => {
  const f = await fixture(t, { firstInvalid: true });
  assert.equal(
    (await f.session.extract('Read', schema, { fallback: 'second', roles: ['text'] })).value,
    'Literal',
  );
  assert.deepEqual(
    f.calls.map((c) => [c.id, c.items.map((i) => i.role)]),
    [
      ['first', ['text']],
      ['second', ['text']],
    ],
  );
});
test('excluded truth fails grounding with no exposure or automatic widening', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.session.extract('Read', schema, { roles: ['heading'], retry: false }), {
    code: 'UNGROUNDED_RESULT',
  });
  assert.deepEqual(f.reads, [['heading']]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].items[0].name, 'Distractor');
});
test('option mutations during observation cannot widen provider disclosure', async (t) => {
  const f = await fixture(t);
  let release;
  f.pause(
    new Promise((r) => {
      release = r;
    }),
  );
  const options = { roles: ['text'], model: 'first', retry: false };
  const pending = f.session.extract('Read', schema, options);
  await Promise.resolve();
  options.roles.push('heading');
  options.model = 'second';
  release();
  await pending;
  assert.deepEqual(
    f.calls[0].items.map((i) => i.role),
    ['text'],
  );
  assert.equal(f.calls[0].id, 'first');
});
test('role narrowing grants no pixels and port schemas reject legacy fields', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.session.extract('Read', schema, { roles: ['text'], visual: true }), {
    code: 'MODEL_DENIED',
  });
  assert.equal(f.reads.length, 0);
  assert.equal(f.captures(), 0);
  assert.throws(() => operationInput('extract', { instruction: 'Read', schema, selector: 'main' }));
  assert.deepEqual(
    operationInput('extract', { instruction: 'Read', schema, roles: ['text'] }).roles,
    ['text'],
  );
});

test('explicit visual extraction retains separate image disclosure', async (t) => {
  const f = await fixture(t, { pixels: true, vision: true });
  await f.session.extract('Read', schema, { roles: ['text'], visual: true, retry: false });
  assert.equal(f.captures(), 1);
  assert.equal(f.calls[0].image, 'iVBORw0KGgoAAA==');
  assert.deepEqual(
    f.calls[0].items.map((i) => i.role),
    ['text'],
  );
});
