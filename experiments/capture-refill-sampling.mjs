// Count actual host memory samples while all waiting calls are rate deferred.
// No browser workload or synthetic change to machine pressure.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const source = (path) => import(pathToFileURL(resolve(root, path)).href);
const { CaptureQueue } = await source('src/capture-queue.js');
const { CoordinationError } = await source('extension/errors.js');
const { sampleCaptureCapacity } = await source('src/memory-budget.js');
for (const scope of ['owner', 'shared']) {
  for (const interval of [0, 40]) {
    let samples = 0,
      blocked = 0,
      checks = 0,
      wakeups = 0,
      samplingMs = 0,
      firstRefusal;
    const queue = new CaptureQueue(
      () => 0,
      async () => {
        samples++;
        const start = performance.now();
        const capacity = await sampleCaptureCapacity();
        samplingMs += performance.now() - start;
        if (!capacity) blocked++;
        return capacity;
      },
    );
    const hold = 500;
    let pulse;
    const admit = () => {
      if (++checks !== 1) return;
      firstRefusal = performance.now();
      if (interval)
        pulse = setInterval(() => {
          wakeups++;
          queue.wake();
        }, interval);
      const refusal = new CoordinationError('RESOURCE_BUSY', 'Fixture refill', { retrySafe: true });
      refusal.details.resource = { scope, retryAfterMs: hold };
      throw refusal;
    };
    const cpu = process.cpuUsage();
    try {
      const result = await new Promise((ok, fail) => queue.enqueue({}, ok, fail, 1, admit));
      const grantMs = Math.round(performance.now() - firstRefusal);
      const usage = process.cpuUsage(cpu);
      assert.equal(result.rateDeferrals, 1);
      assert.equal(checks, 2);
      assert.equal(queue.stats().admitted, 1);
      assert.equal(queue.stats().waiting, 0);
      console.log(
        JSON.stringify({
          scope,
          interval,
          hold,
          wakeups,
          samples,
          blocked,
          grantMs,
          samplingMs: Math.round(samplingMs),
          hostCpuMs: Math.round((usage.user + usage.system) / 1000),
        }),
      );
    } finally {
      clearInterval(pulse);
    }
  }
}
