import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { NativeDecoder, nativeFrame } from '../../src/framing.js';

const before = process.env.AGENTLANE_FRAME_BASELINE;
assert(before, 'Set AGENTLANE_FRAME_BASELINE to a disposable baseline framing module.');
const { NativeDecoder: BaselineDecoder } = await import(pathToFileURL(resolve(before)));
const frame = nativeFrame({ image: 'a'.repeat(600 * 1024) });
const fragments = [];
for (let offset = 0; offset < frame.length; offset += 4096)
  fragments.push(frame.subarray(offset, offset + 4096));

const samples = { baseline: [], candidate: [] };
for (const variant of ['baseline', 'candidate', 'candidate', 'baseline']) {
  const Decoder = variant === 'baseline' ? BaselineDecoder : NativeDecoder;
  for (let trial = 0; trial <= 4; trial++) {
    const messages = [];
    const decoder = new Decoder();
    decoder.on('data', (message) => messages.push(message));
    const cpu = process.cpuUsage();
    const started = performance.now();
    for (let repeated = 0; repeated < 3; repeated++) {
      for (const fragment of fragments) decoder.write(fragment);
    }
    decoder.end();
    const elapsedMs = performance.now() - started;
    const used = process.cpuUsage(cpu);
    assert.equal(messages.length, 3);
    assert(messages.every(({ image }) => image.length === 600 * 1024));
    if (trial > 0) samples[variant].push({ elapsedMs, cpuMs: (used.user + used.system) / 1000 });
  }
}
console.log(
  JSON.stringify(
    { frameBytes: frame.length, fragmentBytes: 4096, framesPerTrial: 3, samples },
    null,
    2,
  ),
);
