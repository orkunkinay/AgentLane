import { freemem } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
export const minimumAvailable = 128 * 1024 * 1024;
export function purgeableBytes(report) {
  const page = Number(/page size of (\d+) bytes/.exec(report)?.[1]);
  const count = Number(/^Pages purgeable:\s+(\d+)\./m.exec(report)?.[1]);
  const bytes = page * count;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0;
}
let sampled = -Infinity,
  purgeable = 0,
  measured = -Infinity,
  sampling = false;
export function availableMemory() {
  const free = freemem();
  if (process.platform !== 'darwin' || free >= minimumAvailable) return free;
  const now = performance.now();
  if (!sampling && now - sampled > 1000) {
    sampled = now;
    sampling = true;
    execFile('/usr/bin/vm_stat', [], options, (error, report) => {
      sampling = false;
      purgeable = error ? 0 : purgeableBytes(report);
      measured = performance.now();
    });
  }
  return free + (now - measured < 1500 ? purgeable : 0);
}

// A browser capture includes the compositor surface, PNG, base64 and transport
// copies. Budget 64 MiB per capture plus a separate 64 MiB host reserve.
const captureBytes = 64 * 1024 ** 2;
export function captureCapacity(free, pressure, report) {
  if (![1, 2].includes(pressure)) return 0;
  const page = Number(/page size of (\d+) bytes/.exec(report)?.[1]);
  const files = Number(/^File-backed pages:\s+(\d+)\./m.exec(report)?.[1]);
  const speculative = Number(/^Pages speculative:\s+(\d+)\./m.exec(report)?.[1]);
  // File-backed pages may be active or dirty. Bound the credit and avoid
  // adding overlapping page classes (including speculative pages in free).
  const cache = (files - speculative) * page;
  const credit = Number.isSafeInteger(cache) && cache > 0 ? cache / (pressure === 2 ? 16 : 8) : 0;
  const budget = free + Math.max(purgeableBytes(report), credit);
  if (budget < minimumAvailable) return 0;
  return Math.min(pressure === 2 ? 2 : 4, Math.floor((budget - captureBytes) / captureBytes));
}

const run = promisify(execFile);
const options = {
  timeout: 250,
  killSignal: 'SIGKILL',
  maxBuffer: 8192,
  env: { LC_ALL: 'C' },
  encoding: 'utf8',
};
export async function sampleCaptureCapacity() {
  if (process.platform !== 'darwin') return captureCapacity(freemem(), 1, '');
  try {
    const [level, vm] = await Promise.all([
      run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], options),
      run('/usr/bin/vm_stat', [], options).catch(() => ({ stdout: '' })),
    ]);
    return captureCapacity(freemem(), Number(level.stdout), vm.stdout);
  } catch {
    return 0;
  }
}
