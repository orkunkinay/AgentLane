import { openSync, closeSync, readSync, fstatSync, constants } from 'node:fs';
import {
  validateConfig,
  openFleet,
  submitCollection,
  workOnce,
  parseBoundedJSON,
} from '../src/platform/worker.js';
function read(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536) throw Error('Configuration file too large');
    const buffer = Buffer.alloc(65537);
    let used = 0,
      n;
    while (used < buffer.length && (n = readSync(fd, buffer, used, buffer.length - used, null)))
      used += n;
    if (used > 65536) throw Error('Configuration file too large');
    return parseBoundedJSON(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)),
    );
  } finally {
    closeSync(fd);
  }
}
const [action, path, arg, extra] = process.argv.slice(2);
let fleet;
try {
  const config = validateConfig(read(path));
  fleet = openFleet(config, { init: action === 'init' });
  let result;
  if (action === 'init' || action === 'health' || action === 'status')
    result = arg ? fleet.status(arg) : fleet.stats();
  else if (action === 'submit') result = submitCollection(fleet, config, read(arg));
  else if (['pause', 'resume', 'revoke'].includes(action)) result = fleet.control(action);
  else if (action === 'cancel') result = fleet.control(action, { id: arg });
  else if (action === 'reconcile') result = fleet.control(action, read(arg));
  else if (action === 'cleanup') result = fleet.cleanup({ before: arg ? Number(arg) : undefined });
  else if (action === 'purge') {
    result = fleet.purge({ before: Number(arg), auditBefore: extra ? Number(extra) : Number(arg) });
    if (result.checkpointPending) process.exitCode = 2;
  } else if (action === 'retention') result = fleet.retentionStatus();
  else if (action === 'dispose') result = fleet.dispose({ id: arg });
  else if (action === 'result') result = fleet.status(arg, { includePrivate: true });
  else if (action === 'monitor') result = { ...fleet.stats(), jobs: fleet.list() };
  else if (action === 'ready') {
    const { launchIsolated } = await import('../src/platform/isolated.js');
    const backend = await launchIsolated({
      origin: config.origin,
      proxy: config.proxy,
      allowedPaths: config.paths,
    });
    try {
      result = { browser: true, queue: fleet.stats(), destinationContacted: false };
    } finally {
      await backend.close();
    }
  } else if (action === 'timeline') result = fleet.timeline(arg);
  else if (action === 'work') {
    const abort = new AbortController();
    process.once('SIGINT', () => abort.abort());
    process.once('SIGTERM', () => abort.abort());
    while (!abort.signal.aborted) {
      const outcomes = await Promise.all(
        Array.from({ length: config.capacity }, () =>
          workOnce(fleet, config, { signal: abort.signal }),
        ),
      );
      if (outcomes.every((r) => !r.worked))
        await new Promise((r) => {
          const timer = setTimeout(done, 1000);
          function done() {
            clearTimeout(timer);
            abort.signal.removeEventListener('abort', done);
            r();
          }
          abort.signal.addEventListener('abort', done, { once: true });
        });
    }
    result = fleet.stats();
  } else throw Error('Unknown fleet command');
  console.log(JSON.stringify(result));
} catch (error) {
  const codes = new Set([
    'GRANT_MISMATCH',
    'STALE_LEASE',
    'REVOKED',
    'QUEUE_FULL',
    'ID_CONFLICT',
    'INVALID_RECONCILIATION',
    'JOB_MISSING',
  ]);
  console.error(
    JSON.stringify({
      ok: false,
      code: codes.has(error.code) ? error.code : 'FLEET_COMMAND_FAILED',
    }),
  );
  /* Fixed diagnostics exclude private values. */
  console.error('Fleet command failed. Check private configuration, grants and operation state.');
  process.exitCode = 1;
} finally {
  fleet?.close();
}
