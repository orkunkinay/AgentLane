import assert from 'node:assert/strict';
import { StringDecoder } from 'node:string_decoder';
import { ReplyLineDecoder } from '../../src/framing.js';

// BrowserClient at 95b06ec used a UTF-8 socket stream and this string receiver.
function baselineReceive() {
  const utf8 = new StringDecoder('utf8');
  let buffer = '';
  return (chunk, messages) => {
    buffer += utf8.write(chunk);
    if (Buffer.byteLength(buffer) > 16 * 1024 * 1024)
      throw Error('Browser bridge message too large');
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      messages.push(JSON.parse(line));
    }
  };
}

function candidateReceive() {
  const decoder = new ReplyLineDecoder();
  return (chunk, messages) => {
    for (const line of decoder.read(chunk)) messages.push(JSON.parse(line));
  };
}

const fragmentBytes = 4096;
const dense = Array.from({ length: 3 }, (_, id) => ({
  id,
  result: { image: '0123abc/'.repeat(87_137), tag: '🧪' },
}));
const status = Array.from({ length: 4096 }, (_, id) => ({
  id,
  result: { state: 'ready', tag: '🧪' },
}));
const results = {};
for (const [workload, expected] of Object.entries({ dense, status })) {
  const payload = Buffer.from(expected.map((message) => JSON.stringify(message) + '\n').join(''));
  const chunks = [];
  for (let offset = 0; offset < payload.length; offset += fragmentBytes) {
    chunks.push(payload.subarray(offset, offset + fragmentBytes));
  }
  const samples = { baseline: [], candidate: [] };
  for (const variant of ['baseline', 'candidate', 'candidate', 'baseline']) {
    for (let trial = 0; trial <= 5; trial++) {
      const receive = variant === 'baseline' ? baselineReceive() : candidateReceive();
      const messages = [];
      const cpu = process.cpuUsage();
      const started = performance.now();
      for (const chunk of chunks) receive(chunk, messages);
      const elapsedMs = performance.now() - started;
      const used = process.cpuUsage(cpu);
      assert.deepEqual(messages, expected);
      if (trial > 0) samples[variant].push({ elapsedMs, cpuMs: (used.user + used.system) / 1000 });
    }
  }
  results[workload] = { totalBytes: payload.length, framesPerTrial: expected.length, samples };
}
console.log(JSON.stringify({ fragmentBytes, ...results }, null, 2));
