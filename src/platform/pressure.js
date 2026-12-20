import { readFileSync } from 'node:fs';
import { freemem, totalmem, loadavg, availableParallelism } from 'node:os';
import { posix } from 'node:path';
const unavailable = () => ({
  memory: 'unavailable',
  cpu: 'unavailable',
  memoryPressure: 'unavailable',
  cpuPressure: 'unavailable',
});
function integer(value) {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('Invalid sample');
  return Number(value);
}
function canonical(path) {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    posix.normalize(path) === path &&
    !path.split('/').includes('..')
  );
}
function unescapeMount(value) {
  return value.replace(/\\(040|011|012|134)/g, (_, octal) =>
    String.fromCharCode(parseInt(octal, 8)),
  );
}
export function cgroupPressure({
  read = (path) => readFileSync(path, 'utf8'),
  free = freemem(),
  total = totalmem(),
  cpus = availableParallelism(),
  load = loadavg()[0],
  platform = process.platform,
} = {}) {
  const hostValid =
    [free, total, cpus, load].every(Number.isFinite) &&
    free >= 0 &&
    total > 0 &&
    free <= total &&
    cpus > 0 &&
    load >= 0;
  const host = {
    free: hostValid ? free : 0,
    total: hostValid ? total : 0,
    cpus: hostValid ? Math.max(1, cpus) : 1,
    load: hostValid ? load : 0,
    cpuQuota: hostValid ? cpus : 1,
  };
  if (platform !== 'linux')
    return {
      ...host,
      conservative: !hostValid,
      telemetry: {
        source: 'host',
        status: hostValid ? 'complete' : 'unavailable',
        ...unavailable(),
        memory: hostValid ? 'measured' : 'unavailable',
        cpu: hostValid ? 'measured' : 'unavailable',
      },
    };
  const sample = (path, max = 4096, trim = true) => {
    const value = read(path);
    if (typeof value !== 'string' || Buffer.byteLength(value) > max) throw Error('Invalid sample');
    return trim ? value.trim() : value;
  };
  let memory = true,
    cpu = true,
    topology = true,
    found = false,
    memoryPressure,
    cpuPressure;
  let root = '/sys/fs/cgroup',
    mountRoot = '/',
    directory;
  try {
    const rows = sample('/proc/self/cgroup', 65536, false)
      .split('\n')
      .filter((line) => line.startsWith('0::'));
    if (rows.length !== 1 || !canonical(rows[0].slice(3))) throw Error('Invalid membership');
    const membership = rows[0].slice(3);
    try {
      const mounts = sample('/proc/self/mountinfo', 1048576, false)
        .split('\n')
        .map((line) => line.split(' - '))
        .filter((parts) => parts.length === 2 && parts[1].startsWith('cgroup2 '))
        .map((parts) => {
          const fields = parts[0].split(' ');
          return {
            mountRoot: unescapeMount(fields[3] || ''),
            root: unescapeMount(fields[4] || ''),
          };
        })
        .filter((row) => canonical(row.root) && canonical(row.mountRoot));
      if (!mounts.length) throw Error('No cgroup2 mount');
      const matching = mounts
        .filter(
          (row) =>
            membership === row.mountRoot ||
            membership.startsWith(row.mountRoot === '/' ? '/' : row.mountRoot + '/'),
        )
        .sort((a, b) => b.mountRoot.length - a.mountRoot.length);
      if (matching.length) {
        ({ root, mountRoot } = matching[0]);
        directory = posix.join(root, membership.slice(mountRoot === '/' ? 0 : mountRoot.length));
      } else if (mounts.length === 1) {
        ({ root, mountRoot } = mounts[0]);
        directory = posix.join(root, membership);
      } else throw Error('Ambiguous namespace mount');
    } catch {
      topology = false;
      directory = posix.join(root, membership);
    }
    directory = posix.resolve(directory);
    if (directory !== root && !directory.startsWith(root + '/'))
      throw Error('Invalid mount mapping');
    let quota = host.cpuQuota,
      actualRootCpu = false;
    for (let depth = 0; depth < 64; depth++) {
      const atRoot = directory === root;
      try {
        let maximum;
        try {
          const value = sample(directory + '/memory.max');
          maximum = value === 'max' ? Infinity : integer(value);
        } catch (error) {
          if (atRoot && mountRoot === '/' && error.code === 'ENOENT') maximum = Infinity;
          else throw error;
        }
        const current = integer(sample(directory + '/memory.current'));
        found = true;
        if (Number.isFinite(maximum)) {
          host.total = Math.min(host.total, maximum);
          host.free = Math.min(host.free, Math.max(0, maximum - current));
        }
      } catch {
        memory = false;
      }
      try {
        let value;
        try {
          value = sample(directory + '/cpu.max');
        } catch (error) {
          if (atRoot && mountRoot === '/' && error.code === 'ENOENT') {
            value = 'max 100000';
            if (depth === 0) actualRootCpu = true;
          } else throw error;
        }
        const fields = value.split(/\s+/);
        if (fields.length !== 2) throw Error('Invalid quota');
        const period = integer(fields[1]);
        if (period === 0) throw Error('Invalid period');
        if (fields[0] !== 'max') {
          const maximum = integer(fields[0]);
          if (maximum === 0) throw Error('Invalid quota');
          quota = Math.min(quota, maximum / period);
        }
        found = true;
      } catch {
        cpu = false;
      }
      if (depth === 0) {
        const psi = (file, kind) => {
          try {
            const rows = sample(directory + '/' + file)
              .split('\n')
              .filter((line) => line.startsWith(kind + ' '));
            if (rows.length !== 1) throw Error('Invalid PSI');
            const match = rows[0].match(
              new RegExp(
                '^' +
                  kind +
                  ' avg10=([0-9]+(?:\\.[0-9]+)?) avg60=([0-9]+(?:\\.[0-9]+)?) avg300=([0-9]+(?:\\.[0-9]+)?) total=([0-9]+)$',
              ),
            );
            if (
              !match ||
              match.slice(1, 4).some((v) => !Number.isFinite(Number(v)) || Number(v) > 100)
            )
              throw Error('Invalid PSI');
            integer(match[4]);
            return Number(match[1]);
          } catch {
            return undefined;
          }
        };
        memoryPressure = psi('memory.pressure', 'some');
        cpuPressure = actualRootCpu ? undefined : psi('cpu.pressure', 'full');
      }
      if (atRoot) break;
      if (depth === 63) {
        topology = false;
        break;
      }
      directory = posix.dirname(directory);
      if (directory !== root && !directory.startsWith(root + '/')) {
        topology = false;
        break;
      }
    }
    host.cpuQuota = quota;
    host.cpus = Math.max(1, quota);
    const complete =
      hostValid &&
      topology &&
      memory &&
      cpu &&
      memoryPressure !== undefined &&
      cpuPressure !== undefined;
    return {
      ...host,
      load: complete ? 0 : host.load,
      ...(memoryPressure === undefined ? {} : { memoryPressure }),
      ...(cpuPressure === undefined ? {} : { cpuPressure }),
      conservative: !complete,
      telemetry: {
        source: 'cgroup-v2',
        status: complete ? 'complete' : found ? 'partial' : 'unavailable',
        memory: memory ? 'measured' : 'unavailable',
        cpu: cpu ? 'measured' : 'unavailable',
        memoryPressure: memoryPressure === undefined ? 'unavailable' : 'measured',
        cpuPressure: cpuPressure === undefined ? 'unavailable' : 'measured',
      },
    };
  } catch {
    return {
      ...host,
      conservative: true,
      telemetry: { source: 'cgroup-v2', status: 'unavailable', ...unavailable() },
    };
  }
}
