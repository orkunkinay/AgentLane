import {
  readFileSync,
  lstatSync,
  realpathSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { resolve, dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cgroupPressure } from './pressure.js';
import { pressureCapacity, assertFleetConfig } from './worker.js';
const states = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'blocked', 'unknown'];
const events = [
  ...states,
  'disposed',
  'dispatched',
  'recovery_before_dispatch',
  'recovery_after_dispatch',
];
function numeric(value) {
  if (!Number.isFinite(value) || value < 0) throw Error('Invalid aggregate metric');
  return value;
}
/** Fixed metric names and enumerated labels exclude all task content and identities. */
export function fleetMetrics(fleet, config, sample = cgroupPressure()) {
  config = assertFleetConfig(fleet, config);
  const snapshot = fleet.monitoring(),
    s = snapshot.stats,
    r = snapshot.retention,
    lines = [];
  function gauge(name, help, value) {
    lines.push(
      `# HELP agentlane_${name} ${help}`,
      `# TYPE agentlane_${name} gauge`,
      `agentlane_${name} ${numeric(value)}`,
    );
  }
  gauge(
    'metrics_generated_seconds',
    'Unix time of this local metrics projection.',
    Date.now() / 1000,
  );
  gauge(
    'fleet_instrumentation_started_seconds',
    'Unix time instrumentation began for this queue.',
    snapshot.startedAt / 1000,
  );
  lines.push(
    '# HELP agentlane_fleet_jobs Current jobs by fixed state.',
    '# TYPE agentlane_fleet_jobs gauge',
  );
  for (const state of states)
    lines.push(`agentlane_fleet_jobs{state="${state}"} ${numeric(s.states[state] || 0)}`);
  lines.push(
    '# HELP agentlane_fleet_lifecycle_events_total Queue lifecycle transitions since instrumentation began.',
    '# TYPE agentlane_fleet_lifecycle_events_total counter',
  );
  for (const event of events)
    lines.push(
      `agentlane_fleet_lifecycle_events_total{event="${event}"} ${numeric(snapshot.events[event])}`,
    );
  gauge('fleet_capacity_slots', 'Stored configuration capacity.', config.capacity);
  gauge(
    'fleet_admitted_slots',
    'Current advisory resource admission capacity.',
    pressureCapacity(config, sample),
  );
  gauge('fleet_active_cost', 'Reserved cost including unknown outcomes.', s.activeCost);
  if (typeof sample.conservative === 'boolean')
    gauge(
      'resource_sample_conservative',
      'One when incomplete resource accounting limits admission to at most one slot.',
      Number(sample.conservative),
    );
  gauge('fleet_oldest_queued_seconds', 'Age of oldest queued job.', s.oldestQueuedMs / 1000);
  gauge('fleet_paused', 'Whether queue admission is paused.', Number(s.paused));
  gauge('fleet_revoked', 'Whether queue grant is revoked.', Number(s.revoked));
  gauge(
    'resource_available_memory_bytes',
    'Available host or cgroup memory estimate.',
    sample.free,
  );
  gauge(
    'resource_used_memory_bytes',
    'Used host or cgroup memory accounting estimate.',
    Math.max(0, sample.total - sample.free),
  );
  gauge('resource_memory_limit_bytes', 'Host or cgroup memory budget estimate.', sample.total);
  gauge(
    'resource_cpu_capacity',
    'Effective advisory CPU slots, minimum one for fractional quotas.',
    sample.cpus,
  );
  if (sample.telemetry?.cpu === 'measured' && sample.cpuQuota !== undefined)
    gauge(
      'resource_cpu_quota_cores',
      'Effective visible CPU quota in cores including fractional values.',
      sample.cpuQuota,
    );
  gauge('resource_load', 'Host load fallback, zero for complete cgroup accounting.', sample.load);
  if (sample.memoryPressure !== undefined)
    gauge(
      'resource_memory_psi_percent',
      'Local memory some PSI avg10 percentage.',
      sample.memoryPressure,
    );
  if (sample.cpuPressure !== undefined)
    gauge('resource_cpu_psi_percent', 'Local CPU full PSI avg10 percentage.', sample.cpuPressure);
  if (process.platform === 'linux') {
    try {
      const line = readFileSync('/proc/self/cgroup', 'utf8')
        .split('\n')
        .find((l) => l.startsWith('0::'));
      const relative = line?.slice(3);
      if (relative?.startsWith('/') && !relative.split('/').includes('..')) {
        const cpu = readFileSync(
          '/sys/fs/cgroup' + (relative === '/' ? '' : relative) + '/cpu.stat',
          'utf8',
        ).match(/^usage_usec ([0-9]+)$/m);
        if (cpu)
          lines.push(
            '# HELP agentlane_resource_cpu_usage_seconds_total Cumulative CPU consumed by current cgroup.',
            '# TYPE agentlane_resource_cpu_usage_seconds_total counter',
            `agentlane_resource_cpu_usage_seconds_total ${numeric(Number(cpu[1]) / 1000000)}`,
          );
      }
    } catch {
      /* Unsupported or inaccessible cgroup CPU accounting omits this series. */
    }
  }
  gauge('fleet_database_bytes', 'Allocated main database size.', r.databaseBytes);
  gauge(
    'fleet_private_terminal_jobs',
    'Terminal jobs retaining private payload or result.',
    r.privateTerminalJobs,
  );
  gauge(
    'fleet_purge_checkpoint_pending',
    'Whether last purge needs checkpoint retry.',
    r.lastPurge?.checkpointPending || 0,
  );
  return lines.join('\n') + '\n';
}
export function writeMetricsFile(path, text) {
  const dir = realpathSync(dirname(resolve(path))),
    target = join(dir, basename(path));
  if (!/^[a-zA-Z0-9_.-]+\.prom$/.test(basename(target)) || Buffer.byteLength(text) > 65536)
    throw Error('Invalid local metrics destination');
  const d = lstatSync(dir);
  if (!d.isDirectory() || d.uid !== process.getuid() || d.mode & 0o077)
    throw Error('Private metrics directory required');
  try {
    const s = lstatSync(target);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077)
      throw Error('Unsafe metrics destination');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const temporary = join(dir, '.metrics-' + randomUUID());
  let fd;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, target);
    const directory = openSync(dir, 'r');
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(temporary);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
