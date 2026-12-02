// Self-host this module on the relying party. The endpoint checks the expected
// transaction AND the browser's current authenticated session on every request.
export async function waitForSignIn(endpoint, { signal, timeoutMs = 120000 } = {}) {
  const target = new URL(endpoint, location.href);
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.origin !== location.origin ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw Error('Select a same-origin status path without credentials, query or fragment.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000)
    throw Error('Invalid sign-in timeout.');
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline;
  let interval = 500;
  for (;;) {
    const response = await fetch(target, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: stop,
    });
    await response.body?.cancel();
    if (response.status === 204) return;
    if (response.status !== 202)
      throw Error('The sign-in status endpoint refused the transaction.');
    await new Promise((resolve, reject) => {
      stop.throwIfAborted();
      const abort = () => {
        clearTimeout(timer);
        reject(stop.reason);
      };
      const timer = setTimeout(() => {
        stop.removeEventListener('abort', abort);
        resolve();
      }, interval);
      stop.addEventListener('abort', abort, { once: true });
    });
    interval = Math.min(5000, interval * 2);
  }
}
