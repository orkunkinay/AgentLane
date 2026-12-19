// Controlled scheduling experiment. No browser or host pressure is generated.
import { performance } from 'node:perf_hooks';
import { cachedTelemetry } from '../src/resource-policy.js';
const sampleDelayMs = 100;
const blockingSample = () => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sampleDelayMs);
  return 1;
};
const asyncSample = () => new Promise((resolve) => setTimeout(() => resolve(1), sampleDelayMs));
async function trial(read) {
  const start = performance.now();
  const control = new Promise((resolve) => setTimeout(() => resolve(performance.now() - start), 0));
  read();
  return await control;
}
const baseline = [],
  updated = [];
for (let i = 0; i < 5; i++) {
  baseline.push(await trial(blockingSample));
  updated.push(await trial(cachedTelemetry(asyncSample, { intervalMs: 1000, maxAgeMs: 1500 })));
}
console.log(
  JSON.stringify(
    {
      fixture: 'telemetry-control-latency',
      sampleDelayMs,
      baselineControlMs: baseline,
      updatedControlMs: updated,
      limitation:
        'Injected sampler isolates event-loop delay. This does not measure browser or physical human responsiveness.',
    },
    null,
    2,
  ),
);
