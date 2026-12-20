import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, rename, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixtureBrowserEnvironment, registerFixtureNativeHost } from './native-host-fixture.mjs';
const profile = await mkdtemp(join(tmpdir(), 'al-native-check-'));
const override = process.env.AGENTLANE_TEST_NATIVE_LAUNCHER;
try {
  delete process.env.AGENTLANE_TEST_NATIVE_LAUNCHER;
  const environment = await fixtureBrowserEnvironment(profile);
  if (process.platform === 'linux') {
    assert.notEqual(environment.HOME, process.env.HOME);
    assert(environment.XDG_CONFIG_HOME.startsWith(profile + '/'));
  } else assert.equal(environment.HOME, process.env.HOME);
  const launcher = join(profile, 'launcher');
  await writeFile(launcher, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const manifest = await registerFixtureNativeHost({
    profile,
    extensionId: 'a'.repeat(32),
    launcher,
    stateDir: join(profile, 'state'),
  });
  await assert.rejects(
    registerFixtureNativeHost({
      profile,
      extensionId: 'a'.repeat(32),
      launcher,
      stateDir: join(tmpdir(), 'outside-fixture-state'),
    }),
  );
  const info = JSON.parse(await readFile(manifest));
  assert.equal(info.path, launcher);
  assert.deepEqual(info.allowed_origins, [`chrome-extension://${'a'.repeat(32)}/`]);
  if (process.platform === 'linux') {
    const registered = join(
      environment.XDG_CONFIG_HOME,
      'google-chrome-for-testing/NativeMessagingHosts/org.agentlane.browser.json',
    );
    assert.equal(await realpath(registered), await realpath(manifest));
    assert.equal((await lstat(join(profile, 'native-fixture.json'))).mode & 0o077, 0);
    await rename(manifest, manifest + '.disabled');
    await assert.rejects(readFile(registered), { code: 'ENOENT' });
    await rename(manifest + '.disabled', manifest);
    const denied = join(profile, 'not-executable');
    await writeFile(denied, 'fixture', { mode: 0o600 });
    process.env.AGENTLANE_TEST_NATIVE_LAUNCHER = denied;
    await assert.rejects(
      registerFixtureNativeHost({
        profile,
        extensionId: 'a'.repeat(32),
        launcher,
        stateDir: join(profile, 'state'),
      }),
    );
  }
  console.log(
    JSON.stringify({ platform: process.platform, privateRegistration: true, profileOnly: true }),
  );
} finally {
  if (override === undefined) delete process.env.AGENTLANE_TEST_NATIVE_LAUNCHER;
  else process.env.AGENTLANE_TEST_NATIVE_LAUNCHER = override;
  await rm(profile, { recursive: true, force: true });
}
