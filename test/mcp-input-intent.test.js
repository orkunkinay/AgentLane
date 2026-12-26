import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const point = { x: 100, y: 90 };
const frame = randomUUID();
const coordinates = { frame, ...point };
const origin = 'https://example.test';
const file = { name: 'fixture.txt', origin, ...point };
const secret = 'synthetic-private-content';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'al-input-'));
  const client = new Client({ name: 'input-fixture', version: '1' });
  const sent = [];
  const server = createServer((socket) => {
    createInterface({ input: socket }).on('line', (line) => {
      const { id, op } = JSON.parse(line);
      sent.push(op);
      const result = op === '__hello' ? { protocol: 2, collaboration: true } : { ok: true };
      socket.write(JSON.stringify({ id, result }) + '\n');
    });
  });
  t.after(async () => {
    await client.close();
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((done) => server.listen(join(dir, 'browser.sock'), done));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/mcp.js'],
      env: { AGENTLANE_STATE_DIR: dir },
      stderr: 'pipe',
    }),
  );
  const call = (op, args) => client.callTool({ name: 'lane_' + op, arguments: args });
  return { client, call, sent };
}

test('the eight MCP schemas reject unknown fields instead of choosing default actions', async (t) => {
  const { client, call, sent } = await fixture(t);
  const { tools } = await client.listTools();
  const cases = [
    ['open', { url: origin, acton: 'adopt', offerId: randomUUID() }],
    ['screenshot', { guardpoint: point }],
    ['screenshot', { guardPoint: { ...point, [secret]: secret } }],
    ['click', { ...coordinates, action: 'hover' }],
    ['click', { ...coordinates, gestuer: 'hover' }],
    ['click', { ...coordinates, [secret]: secret }],
    ['type', { frame, text: secret, upload: file }],
    ['type', { frame, text: '', file: { ...file, base46: secret } }],
    ['key', { frame, key: 'Enter', ctrlKey: true }],
    ['scroll', { ...coordinates, deltaX: 0, deltaY: 10, target: secret }],
    ['navigate', { url: origin, newTab: true }],
    ['close', { surfaceId: randomUUID() }],
  ];
  for (const [op, args] of cases) {
    const refusal = await call(op, args);
    assert.equal(refusal.isError, true, op);
    assert.match(refusal.content[0].text, /not dispatched/i);
    assert(!JSON.stringify(refusal).includes(secret));
  }
  assert.deepEqual(sent, []);
  assert.equal(tools.length, 8);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    for (const child of Object.values(tool.inputSchema.properties))
      if (child.type === 'object') assert.equal(child.additionalProperties, false, tool.name);
  }
  for (const [gesture, expected] of [
    [undefined, 'click'],
    ['hover', 'hover'],
  ]) {
    const result = await call('click', { ...coordinates, gesture });
    assert.ok(!result.isError);
    assert.equal(sent.at(-1), expected);
  }
  assert.deepEqual(sent, ['__hello', 'click', 'hover']);
});

test('incomplete or conflicting MCP options are refused before lease or frame use', async (t) => {
  const { call, sent } = await fixture(t);
  const offerId = randomUUID();
  const cases = [
    ['click', { ...coordinates, endX: 80, endY: 70 }],
    ['click', { ...coordinates, origin }],
    ['click', { ...coordinates, gesture: 'hover', origin }],
    ['click', { ...coordinates, gesture: 'drag', origin, endY: 20 }],
    ['click', { ...coordinates, gesture: 'drag', endX: 10, endY: 20 }],
    ['click', { ...coordinates, gesture: 'followHere' }],
    ['click', { ...coordinates, gesture: 'downloadText', origin: origin + '/' }],
    ['click', { ...coordinates, gesture: 'downloadBytes', origin, endX: 10 }],
    ['type', { frame, text: secret, file: { ...file, base64: 'QQ==' } }],
    ['type', { frame, text: '', file: { ...file, base64: 'QQ' } }],
    [
      'type',
      { frame, text: '', file: { ...file, base64: Buffer.alloc(65537).toString('base64') } },
    ],
    ['type', { frame, text: secret, file: { ...file, origin: origin + '/path' } }],
    ['type', { frame, text: secret, file: { ...file, name: '../private' } }],
    ['open', { url: origin, offerId }],
    ['open', { action: 'open', url: origin, reason: 'manual_review' }],
    ['open', { action: 'resume', url: origin }],
    ['open', { action: 'release', offerId }],
    ['open', { action: 'status', reason: 'manual_review' }],
    ['open', { action: 'handoff', reason: 'manual_review', surfaceId: randomUUID() }],
    [
      'open',
      { action: 'wait', surfaceId: randomUUID(), interventionId: randomUUID(), url: origin },
    ],
  ];
  for (const [op, args] of cases) {
    const refusal = await call(op, args);
    assert.equal(refusal.isError, true, op);
    assert.equal(refusal.structuredContent.code, 'INVALID_REQUEST');
    assert.equal(refusal.structuredContent.mayHaveExecuted, false);
    assert(!JSON.stringify(refusal).includes(secret));
  }
  assert.deepEqual(sent, []);
  for (const [op, args, expected] of [
    ['open', { url: origin }, 'open'],
    ['open', { action: 'adopt', url: origin, offerId }, 'adopt'],
    ['click', { ...coordinates, gesture: 'drag', origin, endX: 0, endY: 0 }, 'drag'],
    ['click', { ...coordinates, gesture: 'downloadBytes', origin }, 'downloadBytes'],
    ['click', { ...coordinates, gesture: 'downloadText', origin }, 'downloadText'],
    ['click', { ...coordinates, gesture: 'followHere', origin }, 'followHere'],
    ['type', { frame, text: 'test' }, 'type'],
    ['type', { frame, text: 'test', file }, 'attachText'],
    [
      'type',
      { frame, text: '', file: { ...file, base64: Buffer.alloc(65536).toString('base64') } },
      'attachBytes',
    ],
  ]) {
    const result = await call(op, args);
    assert.ok(!result.isError, op);
    assert.equal(sent.at(-1), expected);
  }
  assert.deepEqual(sent, [
    '__hello',
    'open',
    'adopt',
    'drag',
    'downloadBytes',
    'downloadText',
    'followHere',
    'type',
    'attachText',
    'attachBytes',
  ]);
});
