import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { availableMemory } from './memory-budget.js';
import { resourcePolicy } from './resource-policy.js';

export const executeControl = promisify(execFile);
export const cgroupRoot = '/sys/fs/cgroup';
const read = (path) => readFileSync(path, 'utf8').trim();
const numberAt = (directory, name) => Number(read(join(directory, name)));
export function psi(text) {
  const value = /^some avg10=(\d+(?:\.\d+)?) /m.exec(text)?.[1];
  if (value === undefined) throw Error('Missing PSI pressure sample.');
  return Number(value);
}
export function cgroupPath(value) {
  if (
    !/^\/(?:[A-Za-z0-9_@.\\:-]+\/)*[A-Za-z0-9_@.\\:-]+$/.test(value) ||
    value.split('/').some((part) => part === '.' || part === '..')
  )
    throw Error('Unsafe or missing cgroup identity.');
  return join(cgroupRoot, value);
}

export async function bootIdentity() {
  if (process.platform === 'linux') return read('/proc/sys/kernel/random/boot_id');
  if (process.platform === 'darwin') {
    const { stdout } = await executeControl('/usr/sbin/sysctl', ['-n', 'kern.boottime'], {
      timeout: 1000,
    });
    const boot = /sec\s*=\s*(\d+),\s*usec\s*=\s*(\d+)/.exec(stdout);
    if (boot) return boot.slice(1).join('.');
  }
  throw Error('Could not verify OS boot identity.');
}

export function verifyGroup(directory, { memory, pids, cpuPercent, high }) {
  const [quota, period] = read(join(directory, 'cpu.max')).split(/\s+/).map(Number);
  if (
    !(numberAt(directory, 'memory.max') <= memory) ||
    !(numberAt(directory, 'pids.max') <= pids) ||
    numberAt(directory, 'memory.swap.max') !== 0 ||
    !(period > 0 && quota > 0 && quota / period <= cpuPercent / 100 + 0.00001) ||
    (high !== undefined && !(numberAt(directory, 'memory.high') <= high))
  )
    throw Error('Effective cgroup settings do not meet the configured limits.');
}

export function linuxProcessIdentity(pid) {
  try {
    const stat = read('/proc/' + pid + '/stat');
    const birth = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[19];
    const group = /^0::(\/[^\n]+)$/m.exec(read('/proc/' + pid + '/cgroup'))?.[1];
    if (!/^\d+$/.test(birth ?? '') || !group) throw Error('Unverified Linux process identity.');
    return { birth, group };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return;
    throw error;
  }
}
export function groupPopulated(group) {
  try {
    const value = /^populated ([01])$/m.exec(read(join(group, 'cgroup.events')))?.[1];
    if (!value) throw Error('Cannot read cgroup population.');
    return value === '1';
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function linuxUsage(group) {
  try {
    const cpuMicros = Number(/^usage_usec (\d+)$/m.exec(read(join(group, 'cpu.stat')))?.[1]);
    const memoryPeakBytes = numberAt(group, 'memory.peak');
    if (Number.isFinite(cpuMicros) && Number.isFinite(memoryPeakBytes))
      return { cpuMicros, memoryPeakBytes };
  } catch {
    // A telemetry failure never changes the exit receipt.
  }
}
export function linuxObservation(directory, limits) {
  verifyGroup(directory, {
    memory: limits.memoryMax,
    pids: limits.tasksMax,
    cpuPercent: limits.cpuPercent,
    high: limits.memoryHigh,
  });
  const current = numberAt(directory, 'memory.current');
  const maximum = numberAt(directory, 'memory.max');
  const host = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(read('/proc/meminfo'))?.[1]) * 1024;
  const hostTotal = Number(/^MemTotal:\s+(\d+) kB$/m.exec(read('/proc/meminfo'))?.[1]) * 1024;
  const pressure = Object.fromEntries(
    ['memory', 'cpu', 'io'].map((key) => [
      key,
      Math.max(psi(read('/proc/pressure/' + key)), psi(read(join(directory, key + '.pressure')))),
    ]),
  );
  const oom = Number(/^oom_kill (\d+)$/m.exec(read(join(directory, 'memory.events')))?.[1]);
  const pids = numberAt(directory, 'pids.current');
  if (![host, hostTotal, current, maximum, pids, oom].every(Number.isFinite))
    throw Error('Incomplete Linux sample.');
  return {
    available: Math.min(host, maximum - current),
    hostTotal,
    current,
    maximum,
    pids,
    oom,
    ...pressure,
    critical: pressure.memory >= 10 || pids >= limits.tasksMax,
    high:
      pressure.memory >= 2 ||
      pressure.cpu >= 75 ||
      pressure.io >= 12 ||
      current >= limits.memoryHigh ||
      pids >= limits.tasksMax * 0.9,
  };
}
export function macObservation() {
  const policy = resourcePolicy();
  return {
    available: availableMemory(),
    mode: policy.mode,
    critical: !policy.allowExpensive,
    high: policy.mode === 'conserve',
  };
}
