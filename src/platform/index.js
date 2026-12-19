import { policyFor, denied } from './policy.js';
import { executionSession } from './session.js';
import { safeError } from './failures.js';
export { capabilities, grantSchema } from './catalog.js';
export { openAI, anthropic, estimateCost } from './models.js';
export { openCheckpoints } from './checkpoints.js';
export { compileExtraction } from './fields.js';
export { policyFor, needsReview } from './policy.js';

export async function chromeEnvironment(options = {}) {
  try {
    return await (await import('./chrome.js')).chromeEnvironment(options);
  } catch (e) {
    throw safeError(e);
  }
}

async function start(mode, config) {
  let backend;
  try {
    const { environment, models, approve, onEvent, onUsage, checkpoints, signal, proxy } = config;
    const policy = policyFor(config.policy);
    if (signal?.aborted) throw denied('OPERATION_CANCELLED');
    if (mode === 'chrome') {
      if (approve !== undefined || proxy !== undefined) throw denied();
      backend = await (await import('./chrome.js')).chromeBackend({ policy, environment, signal });
    } else {
      if (environment !== undefined) throw denied();
      const allowedPaths = policy.urls.map((href) => {
        const url = new URL(href);
        if (href !== policy.origin + url.pathname || /[%\\]/.test(url.pathname))
          throw denied('INVALID_GRANT');
        return url.pathname;
      });
      backend = await (
        await import('./isolated.js')
      ).launchIsolated({ origin: policy.origin, proxy, allowedPaths, signal });
    }
    if (signal?.aborted) throw denied('OPERATION_CANCELLED');
    return executionSession({
      backend,
      policy,
      models,
      approve,
      onEvent,
      onUsage,
      signal,
      checkpoints,
      boundary: mode === 'chrome' ? 'chrome/' + environment : 'isolated',
    });
  } catch (e) {
    if (backend) await backend.close().catch(() => {});
    throw safeError(e, { cancelled: config?.signal?.aborted });
  }
}
export function connectChrome(config) {
  return start('chrome', config);
}
export function createIsolatedSession(config) {
  return start('isolated', config);
}
