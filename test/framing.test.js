import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NativeDecoder, nativeFrame } from '../src/framing.js';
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
  assert.equal(decoder.body.length, 0);
  for (let offset = 4; offset < frame.length; offset += 4096) {
    const tail = frame.subarray(offset, offset + 4096);
    decoder.write(offset + 4096 < frame.length ? tail : Buffer.concat([tail, nativeFrame(follow)]));
  }
  decoder.end();
  assert.deepEqual(results, [first, follow]);
});
