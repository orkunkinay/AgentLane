import { fleetMetrics, writeMetricsFile } from '../src/platform/metrics.js';
import { runPool } from '../src/platform/pool.js';
import { cgroupPressure } from '../src/platform/pressure.js';
import { read } from '../src/platform/operator-file.js';
import { checkGateway, privateWorker } from '../src/platform/private-egress.js';
import {
  validateConfig,
  openFleet,
  submitCollection,
  pressureCapacity,
} from '../src/platform/worker.js';
const [action, path, arg, extra] = process.argv.slice(2);
let fleet, relay;
try {
  const config = validateConfig(read(path));
  const privateMode = action === 'work' && arg === '--private-egress';
  if (action === 'work' && ((arg !== undefined && !privateMode) || extra !== undefined))
    throw Error('Invalid worker transport');
  if (privateMode) relay = await privateWorker(config);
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
  else if (action === 'metrics') {
    if (extra !== undefined) throw Error('Invalid metrics arguments');
    const text = fleetMetrics(fleet, config);
    if (arg) {
      writeMetricsFile(arg, text);
      result = { written: true };
    } else {
      process.stdout.write(text);
      result = undefined;
    }
  } else if (action === 'monitor') {
    const sample = cgroupPressure();
    result = {
      ...fleet.stats(),
      jobs: fleet.list(),
      resources: {
        ...sample,
        admittedSlots: pressureCapacity(config, sample),
        configuredSlots: config.capacity,
      },
      retention: fleet.retentionStatus(),
    };
  } else if (action === 'ready') {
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
    const pressured = new Set();
    const report = await runPool(fleet, config, {
      signal: abort.signal,
      beforeClaim: privateMode ? () => checkGateway(config) : undefined,
      onEvent({ type, slot, state }) {
        // Suppress unchanged idle/pressure events. IDs, results and URLs stay
        // out of routine logs. Operators can query per-job history locally.
        const previous = pressured.has(slot);
        if (type === 'pressure') {
          if (previous) return;
          pressured.add(slot);
        } else {
          pressured.delete(slot);
          if (type === 'idle' && !previous) return;
        }
        console.error(JSON.stringify({ event: 'worker.' + type, at: Date.now(), slot, state }));
      },
    });
    result = report.stats;
  } else throw Error('Unknown fleet command');
  if (result !== undefined) console.log(JSON.stringify(result));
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
  try {
    fleet?.close();
  } finally {
    await relay?.close();
  }
}
