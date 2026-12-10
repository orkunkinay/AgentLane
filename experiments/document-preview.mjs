import assert from 'node:assert/strict';
import { cpus, release } from 'node:os';
import { renderDocument } from '../src/document-preview.js';
const trials = 20,
  times = [];
const blank = await renderDocument('');
for (let i = 0; i < trials; i++) {
  const start = performance.now();
  const png = await renderDocument(
    'Staged document ' + i + '\n' + 'A bounded offscreen rendering test.\n'.repeat(32),
  );
  times.push(performance.now() - start);
  assert.equal(png.readUInt32BE(16), 1000);
  assert.equal(png.readUInt32BE(20), 760);
  assert.ok(!png.equals(blank));
  assert.ok(png.subarray(1, 4).equals(Buffer.from('PNG')));
}
times.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      trials,
      cpu: cpus()[0].model,
      kernel: release(),
      node: process.version,
      medianMs: (times[9] + times[10]) / 2,
      p95Ms: times[18],
    },
    null,
    2,
  ),
);
