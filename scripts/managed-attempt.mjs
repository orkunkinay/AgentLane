import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readReceipt, publishReceipt } from '../src/attempt-receipt.js';
import {
  cgroupPath,
  linuxProcessIdentity,
  linuxUsage,
  verifyGroup,
} from '../src/managed-resources.js';

const [directory] = process.argv.slice(2);
const plan = readReceipt(directory, 'plan');
if (!plan) throw Error('Missing launch intent.');
const identity = { run: plan.run, boot: plan.boot, pid: process.pid };
let group, controlError;
if (plan.linux) {
  try {
    const current = linuxProcessIdentity(process.pid);
    if (
      current?.group !== plan.linux.group ||
      !/^[a-f0-9]{32}$/.test(process.env.INVOCATION_ID ?? '')
    )
      throw Error('Service invocation does not match its launch intent.');
    group = cgroupPath(current.group);
    verifyGroup(group, plan.linux);
    verifyGroup(join(group, '..'), plan.linux.parent);
    identity.invocation = process.env.INVOCATION_ID;
    identity.birth = current.birth;
  } catch {
    controlError = true;
  }
}
if (publishReceipt(directory, 'dispatch', identity, true)) {
  const cancelled = () => existsSync(join(directory, 'cancel'));
  if (controlError || cancelled())
    publishReceipt(directory, 'result', {
      run: plan.run,
      started: false,
      cancelled: cancelled(),
      reason: controlError ? 'resource enforcement verification failed' : 'cancelled before spawn',
    });
  else {
    const { command, args, cwd, environment, stdoutSha256, cancelGraceMs } = plan.execution;
    const env = Object.fromEntries(
      ['HOME', 'PATH', 'LANG', 'TMPDIR', ...environment]
        .filter((key) => process.env[key] !== undefined)
        .map((key) => [key, process.env[key]]),
    );
    const startedAt = performance.now();
    const hash = createHash('sha256');
    const capture = [[], []],
      lengths = [0, 0];
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stopping = false,
      spawnError,
      started = false,
      stopDeadline = Infinity;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      if (cancelGraceMs !== undefined) stopDeadline = performance.now() + cancelGraceMs;
      child.kill('SIGTERM');
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    const timer = setInterval(() => {
      if (cancelled()) stop();
      if (performance.now() >= stopDeadline) {
        // The live launcher owns this process group. On Linux the service manager
        // cleans its cgroup when the launcher exits.
        if (plan.linux) process.exit(143);
        else process.kill(-process.pid, 'SIGKILL');
      }
    }, 100);
    child.once('spawn', () => {
      started = true;
    });
    child.on('error', (error) => {
      spawnError = error.code;
    });
    [child.stdout, child.stderr].forEach((stream, index) =>
      stream.on('data', (chunk) => {
        if (!index) hash.update(chunk);
        const kept = chunk.subarray(0, Math.max(0, 4096 - lengths[index]));
        if (kept.length) capture[index].push(kept);
        lengths[index] += chunk.length;
      }),
    );
    await new Promise((resolve) =>
      child.once('close', (code, signal) => {
        clearInterval(timer);
        const digest = hash.digest('hex');
        const verified = stdoutSha256 === undefined ? null : digest === stdoutSha256;
        publishReceipt(directory, 'result', {
          run: plan.run,
          started,
          code,
          signal,
          spawnError,
          cancellationRequested: stopping,
          elapsedMs: Math.round(performance.now() - startedAt),
          usage: group && linuxUsage(group),
          verified,
          stdoutSha256: digest,
          outputBytes: lengths,
          stdout: Buffer.concat(capture[0]).toString('utf8'),
          stderr: Buffer.concat(capture[1]).toString('utf8'),
        });
        resolve();
      }),
    );
  }
}
