import { readFileSync } from 'node:fs';
import { freemem, totalmem, loadavg, availableParallelism } from 'node:os';
import { posix } from 'node:path';
const finiteLimit = (value) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : Infinity);
export function cgroupPressure({
  read = (path) => readFileSync(path, 'utf8'),
  free = freemem(),
  total = totalmem(),
  cpus = availableParallelism(),
  load = loadavg()[0],
  platform = process.platform,
} = {}) {
  if (platform !== 'linux') return { free, total, cpus, load };
  try {
    const line = read('/proc/self/cgroup')
      .split('\n')
      .find((l) => l.startsWith('0::'));
    if (!line) return { free, total, cpus, load };
    const relative = line.slice(3);
    if (!relative.startsWith('/') || relative.split('/').includes('..'))
      throw Error('Invalid cgroup');
    const root = '/sys/fs/cgroup';
    let directory = posix.join(root, relative);
    let found = false,
      memoryPressure = 0,
      cpuPressure = 0;
    for (let depth = 0; depth < 64; depth++) {
      try {
        const maximum = finiteLimit(read(directory + '/memory.max')),
          current = finiteLimit(read(directory + '/memory.current'));
        if (Number.isFinite(maximum) && Number.isFinite(current)) {
          total = Math.min(total, maximum);
          free = Math.min(free, Math.max(0, maximum - current));
        }
        found = true;
      } catch {}
      try {
        const [quota, period] = read(directory + '/cpu.max')
          .trim()
          .split(/\s+/);
        if (quota !== 'max' && Number(quota) > 0 && Number(period) > 0)
          cpus = Math.min(cpus, Number(quota) / Number(period));
        found = true;
      } catch {}
      const psi = (file, kind) => {
        try {
          const match = read(directory + '/' + file).match(
            new RegExp('(?:^|\\n)' + kind + ' avg10=([0-9.]+)'),
          );
          return match ? Number(match[1]) : 0;
        } catch {
          return 0;
        }
      };
      if (depth === 0) {
        memoryPressure = psi('memory.pressure', 'some');
        cpuPressure = psi('cpu.pressure', 'full');
      }
      if (directory === root) break;
      directory = posix.dirname(directory);
      if (!directory.startsWith(root)) break;
    }
    // Host load averages describe unrelated tenants. Cgroup PSI supplies local pressure.
    return {
      free,
      total,
      cpus: Math.max(1, cpus),
      load: found ? 0 : load,
      memoryPressure,
      cpuPressure,
    };
  } catch {
    return { free, total, cpus, load };
  }
}
