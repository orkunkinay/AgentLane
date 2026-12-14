import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReceipt, publishReceipt, syncDirectory } from './attempt-receipt.js';
import {
  bootIdentity,
  cgroupPath,
  executeControl,
  groupPopulated,
  linuxObservation,
  linuxProcessIdentity,
  macObservation,
} from './managed-resources.js';

const runner = fileURLToPath(new URL('../scripts/managed-attempt.mjs', import.meta.url));
const unit = (run) => 'agentlane-attempt-' + run + '.service';
const controlOptions = { timeout: 5000, maxBuffer: 8192 };
const unitArgs = (limits) => [
  '--user',
  '--quiet',
  '--collect',
  '--expand-environment=no',
  '--property=Type=exec',
  '--property=Restart=no',
  '--property=KillMode=control-group',
  '--property=TimeoutStopSec=5s',
  '--property=MemorySwapMax=0',
  '--property=MemoryMax=' + limits.attemptMemoryMax,
  '--property=TasksMax=' + limits.attemptTasksMax,
  '--property=CPUQuota=' + (limits.attemptCpuPercent ?? limits.cpuPercent) + '%',
  '--property=OOMPolicy=kill',
  '--property=StandardOutput=null',
  '--property=StandardError=journal',
];

export async function managedBackend(queue, config) {
  const boot = await bootIdentity();
  const limits = config.linux;
  let slice;
  if (process.platform === 'linux') {
    if (!limits)
      throw Error('Linux execution requires a qualified systemd slice and resource limits.');
    await executeControl('/usr/bin/systemctl', ['--user', 'start', limits.slice], controlOptions);
    const { stdout } = await executeControl(
      '/usr/bin/systemctl',
      ['--user', 'show', '-p', 'ControlGroup', '--value', limits.slice],
      controlOptions,
    );
    slice = stdout.trim();
    const observation = linuxObservation(cgroupPath(slice), limits);
    if (observation.maximum > observation.hostTotal - config.admission.reserveBytes)
      throw Error('The workload slice does not reserve the configured host memory headroom.');
  } else if (limits) throw Error('Linux enforcement cannot be requested on macOS.');

  const directoryFor = (job) => join(queue.directory, job.run);
  const groupFor = (job) => slice + '/' + unit(job.run);
  const pending = new Map();
  const cancellations = new Map();
  function cancel(job, directory, plan, gate) {
    if (!cancellations.has(job.run)) {
      publishReceipt(directory, 'cancel', { run: job.run }, true);
      cancellations.set(job.run, performance.now());
    }
    const grace = plan.execution.cancelGraceMs;
    const requested = cancellations.get(job.run);
    if (!limits || grace === undefined || !gate.invocation || performance.now() - requested < grace)
      return;
    // Escalate from outside the workload. Its launcher can be stalled by a kernel limit.
    cancellations.set(job.run, Infinity);
    const service = unit(job.run);
    executeControl(
      '/usr/bin/systemctl',
      ['--user', 'show', '-p', 'InvocationID', '--value', service],
      controlOptions,
    )
      .then(({ stdout }) => {
        if (stdout.trim() === gate.invocation)
          return executeControl(
            '/usr/bin/systemctl',
            ['--user', 'stop', '--no-block', service],
            controlOptions,
          );
      })
      .catch(() => {
        if (cancellations.has(job.run)) cancellations.set(job.run, performance.now());
      });
  }
  function revoke(job) {
    const directory = directoryFor(job);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    syncDirectory(queue.directory);
    return publishReceipt(directory, 'dispatch', { run: job.run, boot, revoked: true }, true);
  }
  return {
    observe: () => (limits ? linuxObservation(cgroupPath(slice), limits) : macObservation()),
    launch(job, execution) {
      const directory = directoryFor(job);
      mkdirSync(directory, { mode: 0o700 });
      // The attempt directory must survive any crash that preserves the dispatch receipt.
      syncDirectory(queue.directory);
      publishReceipt(directory, 'plan', {
        run: job.run,
        boot,
        execution,
        linux: limits && {
          group: groupFor(job),
          memory: limits.attemptMemoryMax,
          pids: limits.attemptTasksMax,
          cpuPercent: limits.attemptCpuPercent ?? limits.cpuPercent,
          parent: {
            memory: limits.memoryMax,
            pids: limits.tasksMax,
            cpuPercent: limits.cpuPercent,
            high: limits.memoryHigh,
          },
        },
      });
      const attempt = { since: performance.now(), rejected: false };
      pending.set(job.run, attempt);
      const argumentsForRunner = [process.execPath, runner, directory];
      if (limits)
        executeControl(
          '/usr/bin/systemd-run',
          [
            ...unitArgs(limits),
            '--unit=' + unit(job.run),
            '--slice=' + limits.slice,
            '--',
            ...argumentsForRunner,
          ],
          controlOptions,
        ).catch(() => {
          attempt.rejected = true;
        });
      else {
        const child = spawn(process.execPath, argumentsForRunner.slice(1), {
          detached: true,
          stdio: 'ignore',
        });
        child.on('error', () => {
          attempt.rejected = true;
        });
        child.unref();
      }
    },
    inspect(job) {
      const directory = directoryFor(job);
      const plan = readReceipt(directory, 'plan');
      let gate = readReceipt(directory, 'dispatch');
      const launched = pending.get(job.run);
      if (!gate) {
        if (
          job.state !== 'cancelling' &&
          launched &&
          !launched.rejected &&
          performance.now() - launched.since < 10000
        )
          return { alive: true };
        if (revoke(job))
          return launched && job.state !== 'cancelling'
            ? { state: 'failed', result: { reason: 'launcher did not confirm startup' } }
            : { state: 'unstarted' };
        gate = readReceipt(directory, 'dispatch');
      }
      if (gate?.run !== job.run || (plan && plan.run !== job.run))
        throw Error('Attempt identity could not be verified.');
      if (gate.revoked) return { state: 'unstarted' };
      const result = readReceipt(directory, 'result');
      if (
        !plan ||
        gate.boot !== plan.boot ||
        !Number.isSafeInteger(gate.pid) ||
        gate.pid <= 1 ||
        (result && result.run !== job.run)
      )
        throw Error('Attempt evidence is incomplete.');
      let alive = false;
      if (gate.boot === boot) {
        if (limits) {
          const group = groupFor(job);
          alive = groupPopulated(cgroupPath(group));
          if (alive && job.state === 'cancelling') cancel(job, directory, plan, gate);
          if (alive && gate.birth) {
            const current = linuxProcessIdentity(gate.pid);
            if (!current || current.birth !== gate.birth || current.group !== group)
              throw Error('A populated attempt group has no verified launcher.');
          }
        } else {
          try {
            process.kill(-gate.pid, 0);
            alive = true;
          } catch (error) {
            if (error.code !== 'ESRCH') throw error;
          }
        }
      }
      if (alive) {
        if (!limits && job.state === 'cancelling') cancel(job, directory, plan, gate);
        return { alive: true };
      }
      if (!result)
        return {
          state: 'outcome_unknown',
          result: { reason: 'attempt stopped without an exit receipt' },
        };
      if (!result.started) return { state: result.cancelled ? 'cancelled' : 'failed', result };
      if (result.signal || (result.cancellationRequested && result.code !== 0))
        return { state: 'outcome_unknown', result };
      if (result.code !== 0) return { state: 'failed', result };
      return { state: result.verified === false ? 'needs_review' : 'completed', result };
    },
    forget(job) {
      pending.delete(job.run);
      cancellations.delete(job.run);
      rmSync(directoryFor(job), { recursive: true, force: true });
    },
  };
}
