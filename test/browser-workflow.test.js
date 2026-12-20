import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { executeWorkflow, workflowSchema } from '../src/browser-workflow.js';
const data = Buffer.from('fixture').toString('base64');
const sha256 = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex');
async function run(plan, fail) {
  const calls = [];
  const client = {
    close() {},
    async call(op, args, { signal }) {
      calls.push(op);
      signal.throwIfAborted();
      if (fail === op) throw Error('private page details');
      return { data, frame: 'fixture' };
    },
  };
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify(plan) },
    'fixture',
    new AbortController().signal,
    { clientFactory: () => client },
  );
  return { ...result, calls };
}
const base = { url: 'https://example.test', steps: [{ action: 'observe' }] };
test('legacy observation completion does not claim verification', async () => {
  const result = await run(base);
  assert.equal(result.state, 'completed');
  assert.equal(result.result.verification.verified, false);
});
test('final assertion verifies actual final observation and fails closed on mismatch', async () => {
  const ok = await run({ ...base, finalSha256: sha256 });
  assert.equal(ok.result.verification.verified, true);
  assert.deepEqual(ok.calls, ['open', 'screenshot', 'screenshot']);
  const mismatch = await run({ ...base, finalSha256: '0'.repeat(64) });
  assert.equal(mismatch.state, 'needs_review');
  assert.equal(mismatch.result.reason, 'POSTCONDITION_FAILED');
});
test('failed dispatch preserves uncertainty and omits private error text', async () => {
  const result = await run({ ...base, steps: [{ action: 'navigate', url: base.url }] }, 'navigate');
  assert.equal(result.state, 'outcome_unknown');
  assert.equal(result.result.reason, 'BROWSER_OPERATION_FAILED');
  assert.ok(!JSON.stringify(result.result).includes('private'));
});
test('a later action invalidates an earlier verification', async () => {
  const result = await run({
    ...base,
    steps: [{ action: 'verify', sha256 }, { action: 'observe' }],
  });
  assert.equal(result.result.verification.verified, false);
});
test('workflow budgets are bounded', () => {
  assert.throws(() => workflowSchema.parse({ ...base, budgetMs: 0 }));
  assert.throws(() => workflowSchema.parse({ ...base, budgetMs: 600001 }));
});

test('deadline interrupts an in-flight mutation without retrying', async () => {
  let calls = 0;
  const client = {
    close() {},
    async call(op, args, { signal }) {
      calls++;
      await new Promise((resolve, reject) => {
        const keepAlive = setTimeout(resolve, 2000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(keepAlive);
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
  };
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify({ ...base, budgetMs: 100 }) },
    'fixture',
    new AbortController().signal,
    { clientFactory: () => client },
  );
  assert.equal(result.state, 'outcome_unknown');
  assert.equal(result.result.reason, 'BUDGET_EXCEEDED');
  assert.equal(calls, 1);
});
test('cancellation before dispatch has a known cancelled outcome', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify(base) },
    'fixture',
    controller.signal,
    {
      clientFactory: () => ({
        close() {},
        call() {
          throw Error('must not dispatch');
        },
      }),
    },
  );
  assert.equal(result.state, 'cancelled');
  assert.equal(result.result.reason, 'CANCELLED');
});

test('navigation observation refusals settle before postcondition mismatch without replay', async () => {
  const calls = [],
    generations = [];
  let screenshots = 0;
  const client = {
    close() {},
    async call(op, args, options) {
      calls.push(op);
      generations.push(options.pauseGeneration);
      if (op === 'screenshot' && ++screenshots <= 2) {
        const error = Error('private pending navigation');
        error.details = { code: 'OBSERVATION_REQUIRED', mayHaveExecuted: false };
        throw error;
      }
      return { data, frame: 'fixture' };
    },
  };
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify({ ...base, finalSha256: '0'.repeat(64) }) },
    'fixture',
    new AbortController().signal,
    { clientFactory: () => client, pauseGeneration: 'original-admission' },
  );
  assert.equal(result.state, 'needs_review');
  assert.equal(result.result.reason, 'POSTCONDITION_FAILED');
  assert.deepEqual(calls, ['open', 'screenshot', 'screenshot', 'screenshot', 'screenshot']);
  assert(generations.every((value) => value === 'original-admission'));
});
test('read-only waiting never retries ownership, human-control, unknown or mutation errors', async () => {
  for (const [op, code, noEffect] of [
    ['screenshot', 'HUMAN_CONTROL', true],
    ['screenshot', 'TARGET_OWNERSHIP_CONFLICT', true],
    ['screenshot', 'OBSERVATION_REQUIRED', false],
    ['workflowClick', 'OBSERVATION_REQUIRED', true],
  ]) {
    let failures = 0;
    const client = {
      close() {},
      async call(method) {
        if (method === op) {
          failures++;
          const error = Error('private');
          error.details = { code, mayHaveExecuted: !noEffect };
          throw error;
        }
        return { data, frame: 'fixture' };
      },
    };
    const result = await executeWorkflow(
      { checkpoint() {} },
      {
        script: JSON.stringify({
          ...base,
          steps: [{ action: 'click', sha256, x: 1, y: 1, origin: base.url }],
        }),
      },
      'fixture',
      new AbortController().signal,
      { clientFactory: () => client },
    );
    assert.equal(failures, 1);
    assert.equal(result.state, op === 'workflowClick' ? 'outcome_unknown' : 'failed');
    assert(!JSON.stringify(result.result).includes('private'));
  }
});
test('cancellation during pending-document observation prevents the next read and input', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = {
    close() {},
    async call(op) {
      calls++;
      if (op === 'screenshot') {
        controller.abort();
        const error = Error('pending');
        error.details = { code: 'OBSERVATION_REQUIRED', mayHaveExecuted: false };
        throw error;
      }
      return { data, frame: 'fixture' };
    },
  };
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify(base) },
    'fixture',
    controller.signal,
    { clientFactory: () => client },
  );
  assert.equal(result.state, 'cancelled');
  assert.equal(calls, 2);
});

test('persistent observation refusal stops at its fixed attempt bound', async () => {
  let reads = 0;
  const client = {
    close() {},
    async call(op) {
      if (op === 'screenshot') {
        reads++;
        const error = Error('pending');
        error.details = { code: 'OBSERVATION_REQUIRED', mayHaveExecuted: false };
        throw error;
      }
      return {};
    },
  };
  const result = await executeWorkflow(
    { checkpoint() {} },
    { script: JSON.stringify(base) },
    'fixture',
    new AbortController().signal,
    { clientFactory: () => client },
  );
  assert.equal(reads, 16);
  assert.equal(result.state, 'failed');
  assert.equal(result.result.reason, 'BROWSER_OPERATION_FAILED');
});
