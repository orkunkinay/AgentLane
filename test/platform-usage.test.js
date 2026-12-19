import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anthropic, openAI } from 'agentlane/platform';
import { fixtureSession, trial } from '../integrations/cost/fixture.mjs';

const instruction = 'Find the details';
const counts = { inputTokens: 20, cachedInputTokens: 3, outputTokens: 5 };
test('cost receipts include malformed and fallback attempts without exposing provider or page contents', async () => {
  const { events, usage, stats, proposals } = await trial();
  assert.equal(proposals, 1);
  assert.equal(stats.inference.calls, 2);
  assert.equal(stats.inference.tokens, 56);
  assert.equal(usage.length, 2);
  const [first, second] = usage;
  assert.equal(first.sessionId, second.sessionId);
  assert.deepEqual(
    usage.map((e) => [e.call, e.attempt, e.provider, e.task]),
    [
      [1, 1, 'openai', 'observe'],
      [2, 2, 'anthropic', 'observe'],
    ],
  );
  assert.deepEqual(first.pricing, {
    serviceTier: 'default',
    input_tokens: 17,
    cached_input_tokens: 3,
    cache_write_tokens: 0,
    cache_write_1h_tokens: 0,
    output_tokens: 5,
    reasoning_tokens: 2,
  });
  assert.deepEqual(second.pricing, {
    serviceTier: 'standard',
    input_tokens: 17,
    cached_input_tokens: 3,
    cache_write_tokens: 1,
    cache_write_1h_tokens: 3,
    output_tokens: 5,
    reasoning_tokens: 0,
  });
  assert.equal(second.usage.inputTokens, 24);
  assert.ok(
    usage.every(
      (row) => Object.isFrozen(row) && Object.isFrozen(row.usage) && Object.isFrozen(row.pricing),
    ),
  );
  assert.doesNotMatch(
    JSON.stringify([events, usage]),
    /private|test_key|not_json|synthetic.invalid|choice/i,
  );
  assert.doesNotMatch(JSON.stringify(events), /openai|anthropic|gpt|claude|pricing/i);
});
test('an adapter ID cannot impersonate a built-in provider or inject fields into pricing', async (t) => {
  const rows = [];
  const session = fixtureSession({
    models: [
      {
        id: 'openai/private-id',
        infer: async () => ({
          output: { choice: 0 },
          usage: { ...counts, extra: 'PRIVATE' },
          model: 'PRIVATE',
        }),
      },
    ],
    onUsage: (e) => {
      rows.push(e);
      throw Error('ignored');
    },
  });
  t.after(() => session.close());
  await session.open();
  await session.observe('Private fixture');
  assert.equal(rows.length, 0, 'deterministic selection');
  await session.observe(instruction);
  assert.equal(rows[0].provider, 'custom');
  assert.deepEqual(rows[0].usage, counts);
  assert.equal(rows[0].pricing, null);
  assert.doesNotMatch(JSON.stringify(rows), /private/i);
});
test('uncertain transport or cancellation reports unknown usage once without billing a zero', async (t) => {
  for (const cancelled of [false, true]) {
    const rows = [];
    const ctrl = new AbortController();
    const session = fixtureSession({
      models: [
        {
          id: 'fixture',
          async infer() {
            if (cancelled) ctrl.abort();
            throw Error('PRIVATE');
          },
        },
      ],
      onUsage: async (e) => {
        rows.push(e);
        throw Error('sink failure');
      },
      signal: ctrl.signal,
    });
    t.after(() => session.close());
    await session.open();
    await assert.rejects(
      session.observe(instruction),
      (e) => e.code === (cancelled ? 'OPERATION_CANCELLED' : 'MODEL_USAGE_UNKNOWN'),
    );
    assert.equal(session.stats().inference.uncertain, true);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].usage, null);
    assert.equal(rows[0].pricing, null);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  }
});
test('incomplete generation and budget overrun keep usage and mark unpriced dimensions', async (t) => {
  const rows = [];
  const replies = [
    {
      stop_reason: 'max_tokens',
      usage: { input_tokens: 2, output_tokens: 5, cache_creation_input_tokens: 3 },
    },
    {
      status: 'completed',
      service_tier: 'PRIVATE',
      usage: { input_tokens: 2, output_tokens: 5000 },
      output: [null],
    },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()));
  const config = { apiKey: 'fixture', model: 'fixture' };
  const session = fixtureSession({
    models: [anthropic(config), openAI(config)],
    onUsage: (r) => rows.push(r),
  });
  t.after(() => session.close());
  await session.open();
  await assert.rejects(session.observe(instruction), (e) => e.code === 'MODEL_FAILED');
  await assert.rejects(
    session.observe(instruction, { model: 'openai/fixture' }),
    (e) => e.code === 'BUDGET_EXHAUSTED',
  );
  assert.deepEqual(
    rows.map((r) => [r.provider, r.usage.inputTokens, r.usage.outputTokens, r.pricing]),
    [
      ['anthropic', 5, 5, null],
      ['openai', 2, 5000, null],
    ],
  );
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
