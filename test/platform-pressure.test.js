import test from 'node:test';
import assert from 'node:assert/strict';
import { cgroupPressure } from '../src/platform/pressure.js';
const GiB = 1024 ** 3;
const psi = (kind, value = 0) => `${kind} avg10=${value}.00 avg60=0.00 avg300=0.00 total=0`;
function fixture({ membership = '/worker', mountRoot = '/', mount = '/sys/fs/cgroup' } = {}) {
  const files = {
    '/proc/self/cgroup': `0::${membership}\n`,
    '/proc/self/mountinfo': `35 24 0:30 ${mountRoot} ${mount} rw - cgroup2 cgroup rw`,
  };
  const local =
    membership.startsWith(mountRoot) && mountRoot !== '/'
      ? membership.slice(mountRoot.length)
      : membership;
  const leaf = mount + (local === '/' ? '' : local);
  for (const dir of new Set([mount, leaf])) {
    files[dir + '/memory.max'] = 'max';
    files[dir + '/memory.current'] = String(GiB / 4);
    files[dir + '/cpu.max'] = 'max 100000';
  }
  files[leaf + '/memory.max'] = String(GiB);
  files[leaf + '/cpu.max'] = '50000 100000';
  files[leaf + '/memory.pressure'] = psi('some');
  files[leaf + '/cpu.pressure'] = psi('full');
  const read = (path) => {
    if (!(path in files)) throw Object.assign(Error('PRIVATE_FIXTURE_ERROR'), { code: 'ENOENT' });
    return files[path];
  };
  return {
    files,
    leaf,
    mount,
    read,
    run: () =>
      cgroupPressure({
        platform: 'linux',
        read,
        free: 8 * GiB,
        total: 16 * GiB,
        cpus: 32,
        load: 40,
      }),
  };
}
test('valid ceilings preserve actual fractional quota and measured zero PSI', () => {
  const { run } = fixture();
  const s = run();
  assert.equal(s.free, 0.75 * GiB);
  assert.equal(s.total, GiB);
  assert.equal(s.cpuQuota, 0.5);
  assert.equal(s.cpus, 1);
  assert.equal(s.load, 0);
  assert.equal(s.memoryPressure, 0);
  assert.equal(s.cpuPressure, 0);
  assert.equal(s.conservative, false);
  assert.equal(s.telemetry.status, 'complete');
});
test('malformed limits and missing PSI never impersonate measured zero or suppress host load', () => {
  for (const field of [
    'memory.max',
    'memory.current',
    'cpu.max',
    'memory.pressure',
    'cpu.pressure',
  ]) {
    const { run, files, leaf } = fixture();
    files[leaf + '/' + field] = 'garbage';
    const s = run();
    assert(s.conservative);
    assert.equal(s.load, 40);
    assert.equal(s.telemetry.status, 'partial');
    assert(!JSON.stringify(s).includes('PRIVATE_FIXTURE_ERROR'));
    if (field.endsWith('pressure')) {
      assert.equal(s[field === 'memory.pressure' ? 'memoryPressure' : 'cpuPressure'], undefined);
    }
  }
  const { run, files, leaf } = fixture();
  delete files[leaf + '/cpu.pressure'];
  assert.equal(run().telemetry.cpuPressure, 'unavailable');
  assert.equal(run().cpuPressure, undefined);
});
test('zero or excessive values and extra tokens are invalid; zero headroom is measured', () => {
  for (const value of [
    '0 100000',
    '100000 0',
    '1e6 100000',
    '100000 100000 extra',
    'NaN 100000',
    '9007199254740992 100000',
  ]) {
    const { run, files, leaf } = fixture();
    files[leaf + '/cpu.max'] = value;
    assert.equal(run().telemetry.cpu, 'unavailable');
  }
  for (const value of ['-1', 'NaN', '1e9', '9007199254740992']) {
    const { run, files, leaf } = fixture();
    files[leaf + '/memory.max'] = value;
    assert.equal(run().telemetry.memory, 'unavailable');
  }
  const { run, files, leaf } = fixture();
  files[leaf + '/memory.current'] = String(2 * GiB);
  assert.equal(run().free, 0);
  assert.equal(run().telemetry.memory, 'measured');
  files[leaf + '/memory.pressure'] = psi('some', 101);
  assert.equal(run().memoryPressure, undefined);
});
test('finite ancestors narrow memory and CPU without reading beyond mount root', () => {
  const { files, leaf, mount, read } = fixture({
    membership: '/container/worker',
    mountRoot: '/container',
  });
  files[mount + '/memory.max'] = String(GiB / 2);
  files[mount + '/memory.current'] = String(GiB / 4);
  files[mount + '/cpu.max'] = '25000 100000';
  const reads = [];
  const s = cgroupPressure({
    platform: 'linux',
    read: (p) => {
      reads.push(p);
      return read(p);
    },
    free: 8 * GiB,
    total: 16 * GiB,
    cpus: 32,
    load: 40,
  });
  assert.equal(s.free, GiB / 4);
  assert.equal(s.cpuQuota, 0.25);
  assert.equal(s.conservative, false);
  assert(reads.includes(leaf + '/memory.max'));
  assert(!reads.includes('/sys/fs/memory.max'));
});
test('namespace-relative membership and mounted subtree roots map to visible controls', () => {
  for (const options of [
    { membership: '/', mountRoot: '/docker/container' },
    { membership: '/worker', mountRoot: '/docker/container' },
    { membership: '/docker/container/worker', mountRoot: '/docker/container' },
  ]) {
    const f = fixture(options);
    const s = f.run();
    assert.equal(s.telemetry.status, 'complete');
    assert.equal(s.cpuQuota, 0.5);
  }
});
test('unknown topology or cgroup files use explicit conservative host fallback', () => {
  const { run, files } = fixture();
  delete files['/proc/self/mountinfo'];
  assert.equal(run().conservative, true);
  assert.equal(run().load, 40);
  for (const membership of ['0::/../outside', '0::/worker\n0::/other', 'bad']) {
    files['/proc/self/cgroup'] = membership;
    assert.equal(run().telemetry.status, 'unavailable');
    assert.equal(run().load, 40);
  }
  const s = cgroupPressure({
    platform: 'linux',
    read: () => {
      throw Error('PRIVATE_OS_FAILURE');
    },
    free: GiB,
    total: 2 * GiB,
    cpus: 2,
    load: 3,
  });
  assert.equal(s.telemetry.status, 'unavailable');
  assert(s.conservative);
  assert.equal(s.load, 3);
  assert(!JSON.stringify(s).includes('PRIVATE_OS_FAILURE'));
});
test('non-Linux host samples retain behavior and reject invalid host numbers', () => {
  const s = cgroupPressure({ platform: 'darwin', free: GiB, total: 2 * GiB, cpus: 4, load: 1 });
  assert.equal(s.conservative, false);
  assert.equal(s.telemetry.source, 'host');
  assert.equal(s.free, GiB);
  assert.equal(s.memoryPressure, undefined);
  const invalid = cgroupPressure({
    platform: 'linux',
    free: NaN,
    total: 2 * GiB,
    cpus: 4,
    load: 1,
    read: () => {
      throw Error();
    },
  });
  assert.equal(invalid.free, 0);
  assert(invalid.conservative);
});
test('unlimited actual hierarchy root can omit max files while current usage stays measured', () => {
  const { files, leaf, run } = fixture({ membership: '/' });
  delete files[leaf + '/memory.max'];
  delete files[leaf + '/cpu.max'];
  const s = run();
  assert.equal(s.telemetry.status, 'partial');
  assert.equal(s.telemetry.cpu, 'measured');
  assert.equal(s.cpuPressure, undefined);
  assert.equal(s.load, 40);
  assert.equal(s.free, 8 * GiB);
  assert.equal(s.cpuQuota, 32);
});
test('escaped mountpoint spaces resolve without exposing mount paths', () => {
  const mount = '/sys/fs/cgroup view';
  const f = fixture({ membership: '/worker', mountRoot: '/docker/container', mount });
  f.files['/proc/self/mountinfo'] =
    '35 24 0:30 /docker/container /sys/fs/cgroup\\040view rw - cgroup2 cgroup rw';
  const s = f.run();
  assert.equal(s.telemetry.status, 'complete');
  assert.equal(s.cpuQuota, 0.5);
  assert(!JSON.stringify(s).includes('cgroup view'));
});
