import { setMaxListeners } from 'node:events';
import { workOnce, assertFleetConfig } from './worker.js';

const lifecycleFailure = (error) =>
  ['BROWSER_CLEANUP_FAILED', 'BROWSER_LAUNCH_FAILED'].includes(error?.code);

// Trusted executor injection supports controlled scheduling trials only.
export function createPoolRunner(execute) {
  return async function run(fleet, input, { signal, beforeClaim, onEvent } = {}) {
    const config = assertFleetConfig(fleet, input);
    const controller = new AbortController();
    setMaxListeners(config.capacity * 4 + 8, controller.signal);
    const stop = () => controller.abort();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    let failure,
      worked = 0;
    const waiters = new Set();
    const wake = () => {
      for (const done of [...waiters]) done();
    };
    const fail = (error) => {
      if (lifecycleFailure(error) && !lifecycleFailure(failure)) failure = error;
      else failure ??= error;
      stop();
      wake();
    };
    const emit = async (event) => {
      if (onEvent) {
        let timer, aborted;
        try {
          await Promise.race([
            Promise.resolve().then(() => onEvent(Object.freeze(event))),
            new Promise((resolve) => {
              aborted = resolve;
              if (controller.signal.aborted) resolve();
              else controller.signal.addEventListener('abort', aborted, { once: true });
            }),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(Error('Operator event callback timed out')), 5000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', aborted);
        }
      }
    };
    async function idle() {
      if (controller.signal.aborted) return;
      await new Promise((resolve) => {
        const timer = setTimeout(done, 1000);
        function done() {
          clearTimeout(timer);
          waiters.delete(done);
          controller.signal.removeEventListener('abort', done);
          resolve();
        }
        waiters.add(done);
        controller.signal.addEventListener('abort', done, { once: true });
      });
    }
    async function slot(index) {
      while (!controller.signal.aborted) {
        try {
          if (beforeClaim)
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => done(Error('Gateway liveness check timed out')), 5000);
              const aborted = () => done(Error('Pool stopped'));
              function done(error) {
                clearTimeout(timer);
                controller.signal.removeEventListener('abort', aborted);
                error ? reject(error) : resolve();
              }
              controller.signal.addEventListener('abort', aborted, { once: true });
              Promise.resolve()
                .then(() => beforeClaim())
                .then(() => done(), done);
            });
          if (controller.signal.aborted) break;
          const result = await execute(fleet, config, { signal: controller.signal });
          if (result.worked) {
            worked++;
            await emit({ type: 'settled', slot: index, id: result.id, state: result.state });
            wake();
          } else {
            await emit({ type: result.pressure ? 'pressure' : 'idle', slot: index });
            await idle();
          }
        } catch (error) {
          if (!controller.signal.aborted || lifecycleFailure(error)) fail(error);
        }
      }
    }
    try {
      await Promise.allSettled(Array.from({ length: config.capacity }, (_, index) => slot(index)));
      if (failure) throw failure;
      return { worked, stats: fleet.stats() };
    } finally {
      stop();
      wake();
      signal?.removeEventListener('abort', stop);
    }
  };
}
export const runPool = createPoolRunner(workOnce);
