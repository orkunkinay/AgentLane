import test from 'node:test';
import assert from 'node:assert/strict';
import { uniqueFieldRecipe, collectUniqueField } from '../examples/unique-field.mjs';
const config = { prefix: 'Room:', roles: ['text', 'cell'], forbiddenDelimiter: ':' };
test('unique-field recipe refuses duplicate roles, conflicting evidence and forbidden suffix delimiters', () => {
  const r = uniqueFieldRecipe(config);
  assert(Object.isFrozen(r.fields));
  assert.equal(r.select({ value0: null, value1: 'North' }), 'North');
  for (const output of [
    { value0: 'Same', value1: 'Same' },
    { value0: 'East', value1: 'West' },
    { value0: null, value1: null },
    { value0: '09:30', value1: null },
  ])
    assert.equal(r.select(output), null);
  assert.throws(() => uniqueFieldRecipe({ ...config, roles: ['text', 'text'] }));
  assert.throws(() => r.select({ value0: 'North' }));
});
test('one SDK call requests precisely configured roles and propagates authorization failure', async () => {
  let calls = 0;
  const result = await collectUniqueField(
    {
      collect: async (fields) => {
        calls++;
        assert.deepEqual(
          fields.map((f) => f.role),
          config.roles,
        );
        return { value0: 'North', value1: null };
      },
    },
    config,
  );
  assert.equal(result, 'North');
  assert.equal(calls, 1);
  await assert.rejects(
    collectUniqueField(
      {
        collect: async () => {
          throw Object.assign(Error('denied'), { code: 'CAPABILITY_DENIED' });
        },
      },
      config,
    ),
  );
  assert.equal(
    await collectUniqueField(
      {
        collect: async () => {
          throw Object.assign(Error('not ready'), { code: 'FIELD_NOT_READY' });
        },
      },
      config,
    ),
    null,
  );
});
test('CLI help and invalid arguments launch no evaluation', async () => {
  const { spawnSync } = await import('node:child_process');
  const help = spawnSync(process.execPath, ['experiments/comparison/unique-field.mjs', '--help'], {
    encoding: 'utf8',
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /no model calls/);
  const invalid = spawnSync(
    process.execPath,
    ['experiments/comparison/unique-field.mjs', '--invalid'],
    { encoding: 'utf8' },
  );
  assert.equal(invalid.status, 2);
});
