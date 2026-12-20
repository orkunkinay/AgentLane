import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { operationInput } from '../src/platform/catalog.js';
test('operator calls use the discovery schemas and reject substituted parameters', () => {
  const marker = { role: 'heading', name: 'Tonight' };
  const input = { id: 'details', expect: marker, timeoutMs: 1500 };
  const validated = operationInput('execute', input);
  assert.deepEqual(validated, input);
  assert.notEqual(validated.expect, marker);
  const returning = [{ name: 'venue', role: 'text', type: 'string', prefix: 'Venue' }];
  const entry = operationInput('execute', { ...input, returning });
  assert.deepEqual(entry.returning, returning);
  assert.notEqual(entry.returning[0], returning[0]);
  for (const [name, data] of [
    ['__proto__', {}],
    ['readFile', { path: 'private' }],
    ['open', { tabId: 32 }],
    ['inspect', { roles: [] }],
    ['execute', { ...input, value: 'substitute' }],
    ['execute', { ...input, returning: [] }],
    ['execute', { ...input, returning: [{ ...returning[0], selector: 'span' }] }],
    ['act', { instruction: 'view', returning }],
    ['agent', { instruction: 'continue' }],
    ['act', { instruction: 'view', expect: { ...marker, selector: 'div' } }],
  ]) {
    assert.throws(() => operationInput(name, data), {
      name: 'TypeError',
      message: 'INVALID_REQUEST',
    });
  }
});
const call = (command, input) =>
  spawnSync(process.execPath, ['scripts/platform.mjs', command], { input, encoding: 'utf8' });
test('operator validation returns aggregate grants only, including on malformed input', () => {
  const privateValue = 'PRIVATE_FIXTURE_SENTINEL';
  const policy = {
    tenant: 'test',
    user: 'operator',
    agent: 'me',
    objective: 'task',
    readRoles: ['textbox'],
    origin: 'https://catalog.invalid',
    urls: ['https://catalog.invalid/item'],
    actions: [{ mode: 'fill', role: 'textbox', id: 'name', name: 'Name', value: privateValue }],
    expiresAt: Date.now() + 60000,
  };
  const good = call('check-grant', JSON.stringify(policy));
  assert.equal(good.status, 0);
  assert.deepEqual(JSON.parse(good.stdout), {
    valid: true,
    actions: 1,
    urls: 1,
    models: 0,
    pixels: false,
  });
  assert(!good.stderr.includes(privateValue));
  for (const invalid of [
    JSON.stringify({ ...policy, origin: privateValue }),
    privateValue.repeat(5000),
  ]) {
    const bad = call('check-grant', invalid);
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stderr).code, 'INVALID_GRANT');
    assert(!bad.stdout.includes(privateValue) && !bad.stderr.includes(privateValue));
  }
});
test('discovery is offline and names the complete scoped and legacy surfaces', () => {
  const result = call('capabilities');
  assert.equal(result.status, 0);
  const catalog = JSON.parse(result.stdout);
  assert.equal(catalog.mcp.length, 8);
  assert.deepEqual(catalog.operations.find((o) => o.name === 'handoff').modes, ['chrome']);
  assert(!catalog.operations.some((op) => ['evaluate', 'cdp', 'cookies'].includes(op.name)));
  assert.equal(JSON.parse(call('schema').stdout).additionalProperties, false);
});
