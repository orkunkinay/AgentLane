import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { ProcessStdioTransport } from '../src/stdio-transport.js';

test('a broken response stream rejects buffered sends and starts shutdown once', async () => {
  const input = new PassThrough();
  const output = new Writable({ highWaterMark: 1, write() {} });
  let stops = 0;
  const transport = new ProcessStdioTransport(
    () => {
      stops++;
      return transport.close();
    },
    input,
    output,
  );
  await transport.start();
  const pending = Promise.allSettled([
    transport.send({ jsonrpc: '2.0', id: 1, result: {} }),
    transport.send({ jsonrpc: '2.0', id: 2, result: {} }),
  ]);
  assert(output.writableNeedDrain);
  const error = Object.assign(new Error('broken pipe'), { code: 'EPIPE' });
  output.destroy(error);
  const results = await pending;
  assert.deepEqual(
    results.map(({ reason }) => reason),
    [error, error],
  );
  assert.equal(stops, 1);
  assert.equal(input.listenerCount('data'), 0);
  await assert.rejects(transport.send({ jsonrpc: '2.0', id: 3, result: {} }), /closed/);
  input.destroy();
});

test('a response write retains JSON-RPC framing and waits for write completion', async () => {
  const input = new PassThrough();
  let complete, wire;
  const output = new Writable({
    write(chunk, _, callback) {
      wire = chunk.toString();
      complete = callback;
    },
  });
  const transport = new ProcessStdioTransport(
    () => assert.fail('Unexpected shutdown.'),
    input,
    output,
  );
  await transport.start();
  let sent = false;
  const reply = transport.send({ jsonrpc: '2.0', id: 1, result: {} }).then(() => {
    sent = true;
  });
  assert.equal(wire, '{"jsonrpc":"2.0","id":1,"result":{}}\n');
  await Promise.resolve();
  assert.equal(sent, false);
  complete();
  await reply;
  assert(sent);
  await transport.close();
  const closed = once(output, 'close');
  output.destroy();
  await closed;
  input.destroy();
});
