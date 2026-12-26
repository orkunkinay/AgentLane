import assert from 'node:assert/strict';
import test from 'node:test';
import { linuxSandboxDiagnostics } from '../scripts/linux-sandbox-diagnostics.mjs';

test('sandbox diagnostics report bounded facts without paths or raw failures', async () => {
  const privateText = 'PRIVATE_FIXTURE_VALUE';
  const reads = new Map([
    ['/sys/module/apparmor/parameters/enabled', 'Y'],
    ['/proc/sys/kernel/apparmor_restrict_unprivileged_userns', '1'],
    ['/proc/sys/kernel/unprivileged_userns_clone', '1'],
    ['/proc/sys/user/max_user_namespaces', '515934'],
  ]);
  const report = await linuxSandboxDiagnostics({
    platform: 'linux',
    executable: '/private-fixture/chrome',
    pinnedExecutable: '/private-fixture/pinned',
    read: async (path) => reads.get(path) ?? privateText,
    stat: async (path) => {
      if (path.endsWith('chrome-sandbox')) throw Error(privateText);
      return { uid: 0, mode: 0o100755, isFile: () => true, isSymbolicLink: () => false };
    },
  });
  assert.equal(report.restrictedUserNamespaces, '1');
  assert.equal(report.maximumUserNamespaces, '515934');
  assert.deepEqual(report.adjacentSandboxHelper, { state: 'unavailable' });
  assert.deepEqual(report.playwrightExecutable, { state: 'file', rootOwned: true, mode: '755' });
  assert(!JSON.stringify(report).includes(privateText));
  assert(!JSON.stringify(report).includes('private-fixture'));
});

test('missing or malformed kernel facts remain explicitly unavailable', async () => {
  const report = await linuxSandboxDiagnostics({
    platform: 'linux',
    executable: '/fixture/chrome',
    pinnedExecutable: '/fixture/pinned',
    read: async (path) => {
      if (path.includes('apparmor')) throw Error('private failure');
      return 'unexpected data';
    },
    stat: async () => ({ uid: 1000, mode: 0o777, isFile: () => false, isSymbolicLink: () => true }),
  });
  assert.equal(report.apparmorEnabled, 'unavailable');
  assert.equal(report.unprivilegedUserNamespaces, 'unavailable');
  assert.equal(report.maximumUserNamespaces, 'unavailable');
  assert.equal(report.playwrightExecutable.state, 'other');
});

test('non-Linux diagnostic makes no filesystem probes', async () => {
  const fail = () => assert.fail('Unexpected probe');
  assert.equal(
    (
      await linuxSandboxDiagnostics({
        platform: 'darwin',
        read: fail,
        stat: fail,
        executable: '/fixture/chrome',
        pinnedExecutable: '/fixture/pinned',
      })
    ).state,
    'not-applicable',
  );
});
