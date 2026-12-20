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
// Validate the entire invocation before reading a grant, opening SQLite or
// starting a relay. In particular, a stray flag must never turn into a purge.
const commands = {
  init: [],
  health: [],
  status: ['id?'],
  submit: ['file'],
  result: ['id'],
  timeline: ['id'],
  pause: [],
  resume: [],
  revoke: [],
  cancel: ['id'],
  reconcile: ['file'],
  dispose: ['id'],
  cleanup: ['cutoffMs'],
  purge: ['cutoffMs', 'auditCutoffMs?'],
  retention: [],
  metrics: ['file?'],
  monitor: [],
  ready: [],
  work: ['--private-egress?'],
};

function invalid() {
  throw Object.assign(Error('Invalid fleet command'), { code: 'INVALID_COMMAND' });
}
function validate([action, path, ...args]) {
  if (!Object.hasOwn(commands, action) || !file(path)) invalid();
  const spec = commands[action];
  if (args.length > spec.length) invalid();
  for (const [index, field] of spec.entries()) {
    const value = args[index];
    if (value === undefined && field.endsWith('?')) continue;
    if (!value) invalid();
    switch (field.replace(/\?$/, '')) {
      case 'id':
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value) || value.startsWith('--')) invalid();
        break;
      case 'file':
        if (!file(value)) invalid();
        break;
      case 'cutoffMs':
      case 'auditCutoffMs':
        if (
          !/^(0|[1-9][0-9]{0,15})$/.test(value) ||
          Number(value) > (index ? Number(args[0]) : Date.now())
        )
          invalid();
        break;
      case '--private-egress':
        if (value !== '--private-egress') invalid();
        break;
      default:
        invalid();
    }
  }
}
function file(value) {
  return (
    !!value && !value.startsWith('-') && !/[\x00-\x1f\x7f]/.test(value) && value.trim().length > 0
  );
}
function reconciliation(value) {
  const keys = ['id', 'attempt', 'epoch', 'outcome', 'evidenceDigest'];
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(value, k)) ||
    typeof value.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(value.id)
  )
    throw Object.assign(Error('Invalid reconciliation'), { code: 'INVALID_RECONCILIATION' });
  return value;
}
const argv = process.argv.slice(2);
const [action, path, arg, extra] = argv;
if (argv.length === 1 && action === '--help') {
  console.log(
    JSON.stringify({
      usage: 'COMMAND CONFIG_FILE [ARGUMENTS]',
      commands,
      privateOutput: ['result'],
      removesDeduplication: ['cleanup'],
      irreversible: ['revoke', 'dispose', 'purge', 'cleanup'],
    }),
  );
} else {
  let fleet, relay;
  try {
    validate(argv);
    const config = validateConfig(read(path));
    const privateMode = action === 'work' && arg === '--private-egress';
    const review = action === 'reconcile' ? reconciliation(read(arg)) : undefined;
    if (privateMode) relay = await privateWorker(config);
    fleet = openFleet(config, { init: action === 'init' });
    let result;
    if (action === 'init' || action === 'health' || action === 'status')
      result = arg ? fleet.status(arg) : fleet.stats();
    else if (action === 'submit') result = submitCollection(fleet, config, read(arg));
    else if (['pause', 'resume', 'revoke'].includes(action)) result = fleet.control(action);
    else if (action === 'cancel') result = fleet.control(action, { id: arg });
    else if (action === 'reconcile') result = fleet.control(action, review);
    else if (action === 'cleanup') result = fleet.cleanup({ before: Number(arg) });
    else if (action === 'purge') {
      result = fleet.purge({
        before: Number(arg),
        auditBefore: extra ? Number(extra) : Number(arg),
      });
      if (result.checkpointPending) process.exitCode = 2;
    } else if (action === 'retention') result = fleet.retentionStatus();
    else if (action === 'dispose') result = fleet.dispose({ id: arg });
    else if (action === 'result') result = fleet.status(arg, { includePrivate: true });
    else if (action === 'metrics') {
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
    reportFailure(error);
  } finally {
    try {
      fleet?.close();
    } catch {
      reportFailure();
    }
    try {
      await relay?.close();
    } catch {
      reportFailure();
    }
  }
}
function reportFailure(error) {
  const fatal = ['BROWSER_CLEANUP_FAILED', 'BROWSER_LAUNCH_FAILED'].includes(error?.code);
  const codes = new Set([
    'INVALID_COMMAND',
    'GRANT_MISMATCH',
    'STALE_LEASE',
    'REVOKED',
    'QUEUE_FULL',
    'DEADLINE_EXPIRED',
    'ID_CONFLICT',
    'INVALID_RECONCILIATION',
    'JOB_MISSING',
  ]);
  console.error(
    JSON.stringify({
      ok: false,
      code: fatal || codes.has(error?.code) ? error.code : 'FLEET_COMMAND_FAILED',
    }),
  );
  /* Fixed diagnostics exclude private values. */
  if (fatal) {
    console.error('Stop this worker. Verify process and profile cleanup before reconciling work.');
    // Give the normal finalizers time to drain. A lingering browser transport
    // must not keep a quarantined CLI worker alive indefinitely.
    setTimeout(() => process.exit(1), 5000).unref();
  } else
    console.error('Fleet command failed. Check private configuration, grants and operation state.');
  process.exitCode = 1;
}
