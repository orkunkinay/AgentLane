import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionSession } from '../src/platform/session.js';
import { openBrokerStore } from '../src/broker-store.js';
import { openAI } from '../src/platform/models.js';
const fresh = () => 'private_' + randomUUID().replaceAll('-', '');
const usage = { inputTokens: 20, outputTokens: 4, cachedInputTokens: 0 };
const schema = {
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value'],
  additionalProperties: false,
};
function excludes(value, canaries) {
  const text = JSON.stringify(value);
  for (const canary of canaries) assert(!text.includes(canary));
}
function fixture(t, infer) {
  const allowed = fresh(),
    excluded = fresh(),
    instruction = fresh();
  const events = [],
    billing = [],
    calls = [];
  let captures = 0;
  const item = (role, name) => ({
    role,
    name,
    ref: randomUUID().replaceAll('-', ''),
    x: 30,
    y: 30,
    enabled: true,
  });
  const state = {
    origin: 'https://example.com',
    revision: randomUUID(),
    truncated: false,
    items: [item('heading', allowed), item('text', excluded)],
  };
  const session = executionSession({
    policy: {
      tenant: 'synthetic',
      user: 'operator',
      agent: 'privacy-test',
      objective: 'test',
      origin: state.origin,
      urls: [state.origin + '/'],
      readRoles: ['heading', 'text'],
      models: [{ id: 'local-fixture', roles: ['heading'] }],
      expiresAt: Date.now() + 30000,
    },
    boundary: 'synthetic',
    onEvent: (e) => events.push(e),
    onUsage: (e) => billing.push(e),
    models: [
      {
        id: 'local-fixture',
        infer(args) {
          calls.push(args);
          return infer ? infer(args) : { output: { value: allowed }, usage };
        },
      },
    ],
    backend: {
      async open() {},
      async close() {},
      async read(ctx) {
        ctx.check();
        return state;
      },
      async capture() {
        captures++;
        throw Error('Unexpected capture');
      },
    },
  });
  t.after(() => session.close());
  return {
    session,
    allowed,
    excluded,
    instruction,
    events,
    billing,
    calls,
    captures: () => captures,
  };
}
test('authorized SDK and model recipients receive private canaries while telemetry stays metadata-only', async (t) => {
  const f = fixture(t);
  await f.session.open();
  const snapshot = await f.session.inspect();
  assert(JSON.stringify(snapshot).includes(f.allowed));
  assert(JSON.stringify(snapshot).includes(f.excluded));
  const result = await f.session.extract(f.instruction, schema);
  assert.equal(result.value, f.allowed);
  assert.deepEqual(Object.keys(result), ['value']);
  assert.equal(f.calls.length, 1);
  const request = f.calls[0];
  assert(request.instruction.includes(f.instruction));
  assert.equal(request.items[0].name, f.allowed);
  assert.equal(request.items.length, 1);
  excludes(request, [f.excluded, ...snapshot.items.map((item) => item.ref)]);
  assert.equal(request.image, undefined);
  await assert.rejects(f.session.screenshot(), (e) => e.code === 'CAPABILITY_DENIED');
  await assert.rejects(
    f.session.extract(f.instruction, schema, { visual: true }),
    (e) => e.code === 'MODEL_DENIED',
  );
  assert.equal(f.captures(), 0);
  await f.session.close();
  excludes([f.events, f.billing, f.session.stats()], [f.allowed, f.excluded, f.instruction]);
  assert.equal(f.billing.length, 1);
  assert(f.events.some((e) => e.event === 'session.cleanup.complete'));
});
test('private adapter errors are sanitized before public errors and telemetry', async (t) => {
  const errorCanary = fresh();
  const f = fixture(t, () => {
    throw Object.assign(Error(errorCanary), { usage });
  });
  await f.session.open();
  let failure;
  try {
    await f.session.extract(f.instruction, schema);
  } catch (error) {
    failure = error;
  }
  assert.equal(failure.code, 'MODEL_FAILED');
  excludes(
    [String(failure), failure, f.events, f.billing, f.session.stats()],
    [errorCanary, f.allowed, f.excluded, f.instruction],
  );
});
test('revocation withholds an uncooperative model late result without claiming recipient deletion', async (t) => {
  let entered, finish;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const f = fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
        entered();
      }),
  );
  await f.session.open();
  const pending = f.session.extract(f.instruction, schema);
  const rejected = assert.rejects(pending, (e) => e.code === 'GRANT_REVOKED');
  await started;
  await f.session.revoke();
  await rejected;
  const late = fresh();
  finish({ output: { value: late }, usage });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  // The trusted adapter already received authorized content. Revocation cannot
  // erase this deliberately retained test copy or any provider-side copy.
  assert.equal(f.calls[0].items[0].name, f.allowed);
  excludes([f.events, f.billing, f.session.stats()], [late, f.allowed, f.excluded, f.instruction]);
});
test('broker operation projection and SQLite records omit fresh request and capability canaries', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'observation-privacy-'));
  const store = await openBrokerStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const capability = fresh(),
    request = fresh();
  const credential = createHash('sha256').update(capability).digest('hex');
  const session = store.resolveSession(credential, randomUUID());
  const id = store.start(session.session, request, 'semantic');
  store.finish(id, 'COMPLETED');
  const snapshot = store.list();
  assert.equal(snapshot.length, 1);
  assert.deepEqual(Object.keys(snapshot[0]).sort(), ['created', 'id', 'op', 'session', 'state']);
  excludes(snapshot, [capability, request]);
  // Browser replies are not an argument of this metadata-only store API.
  for (const name of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, name));
    for (const canary of [capability, request]) assert(!bytes.includes(canary));
  }
});
test('built-in provider request shaping is checked with an in-process fetch stub only', async (t) => {
  const label = fresh(),
    extra = fresh(),
    key = fresh(),
    responseCanary = fresh();
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url, options };
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 20, output_tokens: 4 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: responseCanary }] }],
    });
  });
  const adapter = openAI({ apiKey: key, model: 'synthetic' });
  let failure;
  try {
    await adapter.infer({
      task: 'extract',
      instruction: 'Read authorized label',
      items: [{ index: 0, role: 'heading', name: label, enabled: true, private: extra }],
      schema,
      signal: new AbortController().signal,
      maxOutputTokens: 128,
    });
  } catch (error) {
    failure = error;
  }
  assert.equal(captured.url, 'https://api.openai.com/v1/responses');
  assert(captured.options.body.includes(label));
  excludes(captured.options.body, [extra, key]);
  assert.equal(captured.options.headers.authorization, 'Bearer ' + key);
  const body = JSON.parse(captured.options.body);
  assert.equal(body.store, false);
  assert.equal(body.tools, undefined);
  assert.equal(captured.options.redirect, 'error');
  assert.equal(failure.code, 'MODEL_OUTPUT_INVALID');
  excludes([String(failure), failure], [label, extra, key, responseCanary]);
});
