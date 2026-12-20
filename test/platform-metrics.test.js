import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  lstatSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig, openFleet } from '../src/platform/worker.js';
import { fleetMetrics, writeMetricsFile } from '../src/platform/metrics.js';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'metrics-test-'));
  const c = validateConfig({
    tenant: 'PRIVATE_TENANT',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'queue'),
    capacity: 2,
    paths: ['/'],
  });
  const f = openFleet(c, { init: true });
  t.after(() => {
    f.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { f, c, root };
}
const sample = {
  free: 1024 ** 3,
  total: 2 * 1024 ** 3,
  cpus: 2,
  load: 0,
  memoryPressure: 1,
  cpuPressure: 2,
};
test('missing pressure remains unavailable and fractional quotas are distinct from slot counts', (t) => {
  const { f, c } = fixture(t);
  const partial = {
    ...sample,
    conservative: true,
    memoryPressure: undefined,
    cpuPressure: 0,
    telemetry: { cpu: 'unavailable' },
    cpuQuota: 2,
  };
  const text = fleetMetrics(f, c, partial);
  assert.match(text, /^agentlane_resource_sample_conservative 1$/m);
  assert.match(text, /^agentlane_fleet_admitted_slots 1$/m);
  assert.match(text, /^agentlane_resource_cpu_psi_percent 0$/m);
  assert.doesNotMatch(text, /resource_memory_psi_percent|resource_cpu_quota_cores/);
  const known = fleetMetrics(f, c, {
    ...sample,
    conservative: false,
    cpus: 1,
    telemetry: { cpu: 'measured' },
    cpuQuota: 0.5,
  });
  assert.match(known, /^agentlane_resource_sample_conservative 0$/m);
  assert.match(known, /^agentlane_resource_cpu_quota_cores 0\.5$/m);
  assert.match(known, /^agentlane_resource_cpu_capacity 1$/m);
});
test('text projection uses fixed names and labels and excludes synthetic private content', (t) => {
  const { f, c } = fixture(t);
  f.submit({
    id: 'PRIVATE_JOB',
    payload: { secret: 'PRIVATE_SENTINEL', url: 'https://private.invalid/secret' },
  });
  const lease = f.claim({ workerId: 'PRIVATE_WORKER', capacity: 2 });
  f.dispatched(lease);
  f.finish(lease, 'failed', { error: 'PRIVATE_ERROR' });
  const text = fleetMetrics(f, c, sample);
  for (const value of [
    'PRIVATE_JOB',
    'PRIVATE_TENANT',
    'PRIVATE_WORKER',
    'PRIVATE_SENTINEL',
    'PRIVATE_ERROR',
    'wikipedia',
    'egress',
    'private.invalid',
    lease.attempt,
    lease.token,
  ])
    assert(!text.includes(value));
  assert(text.endsWith('\n'));
  assert(text.includes('agentlane_fleet_jobs{state="failed"} 1'));
  assert(text.includes('agentlane_fleet_lifecycle_events_total{event="dispatched"} 1'));
  const metric = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(?:state|event)="[a-z_]+"\})? ([0-9.e+-]+)$/;
  for (const line of text.trim().split('\n'))
    if (!line.startsWith('#')) {
      assert(metric.test(line), line);
      assert(Number.isFinite(Number(line.split(' ').at(-1))));
    }
  assert.throws(() => fleetMetrics(f, { ...c, tenant: 'wrong' }, sample), /mismatch/);
});
test('lifetime counters survive audit purge and recovery is counted once', async (t) => {
  const { f, c } = fixture(t);
  f.submit({ id: 'one', payload: {} });
  const lease = f.claim({ workerId: 'w' });
  f.dispatched(lease);
  f.db.prepare('UPDATE jobs SET expires=0 WHERE id=?').run('one');
  f.tx(() => f.recover());
  f.tx(() => f.recover());
  assert.equal(f.monitoring().events.recovery_after_dispatch, 1);
  assert.equal(f.monitoring().events.unknown, 1);
  assert(fleetMetrics(f, c, sample).includes('event="recovery_after_dispatch"} 1'));
  const status = f.status('one');
  f.control('reconcile', {
    id: 'one',
    outcome: 'failed',
    attempt: status.attempt,
    epoch: status.epoch,
    evidenceDigest: 'e'.repeat(64),
  });
  f.dispose({ id: 'one' });
  await new Promise((r) => setTimeout(r, 10));
  assert(f.purge({ before: Date.now() }).audits > 0);
  assert.equal(f.cleanup({ before: Date.now() }).removed, 1);
  assert.equal(f.monitoring().events.dispatched, 1);
});
test('atomic file export keeps private permissions and rejects symlinks and shared directories', (t) => {
  const { root } = fixture(t);
  const dir = join(root, 'collector');
  mkdirSync(dir, { mode: 0o700 });
  const target = join(dir, 'fleet.prom');
  writeMetricsFile(target, '# TYPE example gauge\nexample 1\n');
  writeMetricsFile(target, '# TYPE example gauge\nexample 2\n');
  assert.equal(lstatSync(target).mode & 0o777, 0o600);
  assert(readFileSync(target, 'utf8').includes('example 2'));
  const other = join(dir, 'other');
  writeFileSync(other, 'unchanged');
  const link = join(dir, 'link.prom');
  symlinkSync(other, link);
  assert.throws(() => writeMetricsFile(link, 'bad'));
  assert.equal(readFileSync(other, 'utf8'), 'unchanged');
  chmodSync(dir, 0o755);
  assert.throws(() => writeMetricsFile(target, 'bad'), /Private/);
});

test('CLI metrics emits text or an owner-only file without a JSON trailer', (t) => {
  const { f, c, root } = fixture(t);
  f.submit({ id: 'PRIVATE_CLI_JOB', payload: { secret: 'PRIVATE_CLI_SENTINEL' } });
  const config = join(root, 'config.json');
  writeFileSync(config, JSON.stringify(c), { mode: 0o600 });
  const script = new URL('../scripts/fleet.mjs', import.meta.url).pathname;
  const output = execFileSync(process.execPath, [script, 'metrics', config], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert(output.startsWith('# HELP'));
  assert(!output.includes('PRIVATE_CLI'));
  assert(!output.includes('undefined'));
  assert(output.trim().split('\n').at(-1).startsWith('agentlane_'));
  const dir = join(root, 'metrics');
  mkdirSync(dir, { mode: 0o700 });
  const target = join(dir, 'queue.prom');
  assert.deepEqual(
    JSON.parse(
      execFileSync(process.execPath, [script, 'metrics', config, target], {
        encoding: 'utf8',
        timeout: 15000,
      }),
    ),
    { written: true },
  );
  assert(readFileSync(target, 'utf8').startsWith('# HELP'));
  assert.equal(lstatSync(target).mode & 0o777, 0o600);
});
