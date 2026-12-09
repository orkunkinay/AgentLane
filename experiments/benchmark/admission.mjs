import { setTimeout as delay } from 'node:timers/promises';

// A client-side estimate for this fixture. The bridge still admits every real command.
export function admissionPacer({
  conserve,
  signal,
  clock = () => performance.now(),
  wait = delay,
}) {
  const capacity = 40;
  let available = capacity;
  let rate = conserve ? 12 : 40;
  let last = clock();
  let tail = Promise.resolve();
  const timing = { pacedWaits: 0, pacedMs: 0, observationRefusals: 0, observationRetries: 0 };

  function refill() {
    const now = clock();
    available = Math.min(capacity, available + (Math.max(0, now - last) * rate) / 1000);
    last = now;
  }

  function reserve(cost) {
    const next = tail.then(async () => {
      signal.throwIfAborted();
      refill();
      while (available < cost) {
        const ms = Math.ceil(((cost - available) * 1000) / rate);
        timing.pacedWaits++;
        timing.pacedMs += ms;
        await wait(ms, undefined, { signal });
        refill();
      }
      available -= cost;
    });
    tail = next.catch(() => {});
    return next;
  }

  async function observe(call, credits) {
    for (let retries = 0; ; retries++) {
      await reserve(credits);
      try {
        return await call();
      } catch (error) {
        if (
          error.code !== 'RESOURCE_BUSY' ||
          error.mayHaveExecuted !== false ||
          error.retrySafe !== true
        )
          throw error;
        timing.observationRefusals++;
        const { mode, scope, retryAfterMs } = error.resource ?? {};
        if (
          retries >= 2 ||
          !Number.isInteger(retryAfterMs) ||
          retryAfterMs < 1 ||
          retryAfterMs > 500
        )
          throw error;
        timing.observationRetries++;
        if (scope === 'shared') {
          available = 0;
          last = clock();
          if (mode === 'conserve') rate = 12;
        }
        await wait(retryAfterMs, undefined, { signal });
      }
    }
  }

  return { reserve, observe, stats: () => ({ ...timing }) };
}
