// An explicit local operator trial. The worker receives neither Docker
// authority nor a real queue. Its only bind is the read-only fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createReportOutput, gitText } from '../../experiments/report-output.mjs';
import { renderPlan, verifyRecoveryPolicy } from '../../scripts/check-deployment.mjs';

export function verifyTrial(report) {
  assert.equal(report.restarts, 2);
  assert.equal(report.exit, 0);
  assert.equal(report.oom, false);
  const { events } = report;
  assert(
    events.every((e) => e.schema === 1 && e.event === 'restart-fixture' && e.status !== 'failed'),
  );
  assert.deepEqual(
    events.filter((e) => e.status === 'started').map((e) => e.stage),
    [1, 2, 3],
  );
  assert.deepEqual(
    events.filter((e) => e.status === 'interrupted').map((e) => [e.exitCode, e.dispatched]),
    [
      [71, 0],
      [72, 1],
    ],
  );
  assert.deepEqual(
    events.filter((e) => e.status === 'receipt').map((e) => e.job),
    ['safe', 'uncertain', 'independent'],
  );
  const result = events.at(-1);
  assert.equal(result.status, 'verified');
  assert.equal(result.operatorRevoked, true);
  assert.equal(result.unknownHeld, true);
  for (const key of ['safe', 'uncertain', 'independent']) {
    assert.equal(result.effects[key], 1);
    assert.equal(result[key + 'Dispatches'], 1);
  }
}
async function run(image) {
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const policy = verifyRecoveryPolicy(renderPlan(false), renderPlan(true));
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  assert.match(context, /^[a-zA-Z0-9][\w.-]{0,63}$/);
  const docker = (...args) =>
    execFileSync('docker', ['--context', context, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 1048576,
    }).trim();
  assert.match(
    docker('context', 'inspect', context, '-f', '{{.Endpoints.docker.Host}}'),
    /^unix:\/\//,
  );
  assert.equal(docker('image', 'inspect', image, '--format', '{{.Id}}'), image);
  const output = createReportOutput('restart');
  const recorded = new Date().toISOString();
  const label = 'agentlane.restart=' + randomUUID();
  const path = (file) => fileURLToPath(new URL(file, import.meta.url));
  const report = {
    version: 1,
    recorded,
    revision: gitText(['rev-parse', 'HEAD']),
    image,
    restart: policy.workerRestart,
    network: 'none',
    cpus: 2,
    memoryBytes: 1073741824,
    pids: 256,
    success: false,
    stage: 'setup',
  };
  let container,
    volume,
    interrupted = false;
  const localId = (id) => {
    assert.match(id, /^[a-f0-9]{64}$/);
    return id;
  };
  const status = () =>
    JSON.parse(docker('inspect', '--format', '[{{.RestartCount}},{{json .State}}]', container));
  const readEvents = () =>
    docker('logs', container)
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const cancel = () => {
    interrupted = true;
  };
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  try {
    volume = localId(docker('volume', 'create', '--label', label));
    container = localId(
      docker(
        'create',
        '--pull',
        'never',
        '--label',
        label,
        '--restart',
        policy.workerRestart,
        '--init',
        '--network',
        'none',
        '--cgroupns',
        'private',
        '--user',
        '1000:1000',
        '--cap-drop',
        'ALL',
        '--read-only',
        '--security-opt',
        'no-new-privileges:true',
        '--security-opt',
        'seccomp=' + path('seccomp.json'),
        '--memory',
        '1g',
        '--cpus',
        '2',
        '--pids-limit',
        '256',
        '--shm-size',
        '256m',
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700',
        '--mount',
        'type=volume,source=' + volume + ',target=/state',
        '--mount',
        'type=bind,source=' +
          path('restart-fixture.mjs') +
          ',target=/app/restart-fixture.mjs,readonly',
        '-e',
        'AGENTLANE_WORKER_TMPFS=1',
        '-e',
        'AGENTLANE_RESTART_FIXTURE=private-recovery-v1',
        image,
        'node',
        '/app/restart-fixture.mjs',
      ),
    );
    const host = JSON.parse(docker('inspect', '--format', '{{json .HostConfig}}', container));
    assert.equal(host.NetworkMode, 'none');
    assert.equal(host.ReadonlyRootfs, true);
    assert.deepEqual(host.CapDrop, ['ALL']);
    assert.equal(host.Privileged, false);
    assert.equal(host.Memory, report.memoryBytes);
    assert.equal(host.PidsLimit, report.pids);
    assert.equal(host.NanoCpus, report.cpus * 1e9);
    assert.deepEqual(host.RestartPolicy, { Name: 'on-failure', MaximumRetryCount: 3 });
    report.stage = 'worker';
    output.write(report);
    docker('start', container);
    const end = performance.now() + 210000;
    for (;;) {
      if (interrupted || performance.now() >= end) throw Error('Trial cancelled or timed out');
      await delay(1000);
      const [restarts, state] = status();
      if (state.Status !== 'exited') continue;
      // A nonzero exit before the retry cap can still be restarting.
      if (state.ExitCode !== 0 && restarts < 3 && !state.OOMKilled) continue;
      Object.assign(report, {
        restarts,
        exit: state.ExitCode,
        oom: state.OOMKilled,
        stage: 'verification',
      });
      report.events = readEvents();
      verifyTrial(report);
      report.success = true;
      break;
    }
  } catch {
    if (container && !report.events)
      try {
        report.events = readEvents();
      } catch {}
    report.failure = interrupted ? 'CANCELLED' : 'RESTART_TRIAL_FAILED';
  } finally {
    if (container)
      try {
        docker('rm', '-f', container);
        report.containerRemoved = true;
      } catch {
        report.success = false;
      }
    if (volume)
      try {
        docker('volume', 'rm', volume);
        report.volumeRemoved = true;
      } catch {
        report.success = false;
      }
    process.removeListener('SIGTERM', cancel);
    process.removeListener('SIGINT', cancel);
    output.write(report);
  }
  console.log(JSON.stringify(report));
  if (!report.success) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3)
    throw Error('Supply one immutable qualified local worker image ID');
  await run(process.argv[2]);
}
