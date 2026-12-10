import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NativeDecoder, ReplyLineDecoder, nativeFrame } from '../src/framing.js';
test('native decoder handles fragmented Unicode and coalesced frames', async () => {
  const decoder = new NativeDecoder();
  const results = [];
  decoder.on('data', (v) => results.push(v));
  const data = Buffer.concat([nativeFrame({ text: 'こんにちは 🧪' }), nativeFrame({ id: 2 })]);
  for (const byte of data) decoder.write(Buffer.from([byte]));
  decoder.end();
  assert.deepEqual(results, [{ text: 'こんにちは 🧪' }, { id: 2 }]);
});
test('oversized declared native message rejected before body allocation', async () => {
  const decoder = new NativeDecoder();
  const error = new Promise((r) => decoder.once('error', r));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(20 * 1024 * 1024);
  decoder.write(header);
  assert.match((await error).message, /too large/);
});

test('native decoder emits a fragmented large frame followed by a coalesced reply', async () => {
  const decoder = new NativeDecoder();
  const results = [];
  decoder.on('data', (value) => results.push(value));
  const first = { image: 'a'.repeat(600 * 1024) };
  const follow = { id: 2, state: 'ready' };
  const frame = nativeFrame(first);
  // The valid header alone must not cause an allocation of the declared body.
  decoder.write(frame.subarray(0, 4));
  assert.equal(decoder.body.storage.length, 0);
  for (let offset = 4; offset < frame.length; offset += 4096) {
    const tail = frame.subarray(offset, offset + 4096);
    decoder.write(offset + 4096 < frame.length ? tail : Buffer.concat([tail, nativeFrame(follow)]));
  }
  decoder.end();
  assert.deepEqual(results, [first, follow]);
});

test('broker reply limits apply to a single line across fragmented Unicode and coalesced replies', () => {
  const lines = new ReplyLineDecoder(20);
  const coalesced = Buffer.from('"🧪"\n{"first":1}\n{"second":2}\n');
  assert.deepEqual([...lines.read(coalesced.subarray(0, 3))], []);
  assert.deepEqual(
    [...lines.read(coalesced.subarray(3))].map((line) => JSON.parse(line)),
    ['🧪', { first: 1 }, { second: 2 }],
  );
  assert.deepEqual([...lines.read(Buffer.from('a'.repeat(20)))], []);
  assert.throws(() => [...lines.read(Buffer.from('b'))], /too large/);
  assert.deepEqual([...new ReplyLineDecoder(2).read(Buffer.from('ok\nyo\n'))], ['ok', 'yo']);
  assert.throws(() => [...new ReplyLineDecoder(2).read(Buffer.from('bad\n'))], /too large/);
});
