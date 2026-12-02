import { freemem } from 'node:os';
import { execFileSync } from 'node:child_process';
export const minimumAvailable = 128 * 1024 * 1024;
export function purgeableBytes(report) {
  const page = Number(/page size of (\d+) bytes/.exec(report)?.[1]);
  const count = Number(/^Pages purgeable:\s+(\d+)\./m.exec(report)?.[1]);
  const bytes = page * count;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0;
}
let sampled = -Infinity,
  purgeable = 0;
export function availableMemory() {
  const free = freemem();
  if (process.platform !== 'darwin' || free >= minimumAvailable) return free;
  if (performance.now() - sampled > 1000) {
    sampled = performance.now();
    try {
      purgeable = purgeableBytes(
        execFileSync('/usr/bin/vm_stat', [], {
          timeout: 250,
          maxBuffer: 8192,
          env: { LC_ALL: 'C' },
          encoding: 'utf8',
        }),
      );
    } catch {
      purgeable = 0;
    }
  }
  return free + purgeable;
}
