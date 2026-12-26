import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixtureBrowserEnvironment } from '../experiments/native-host-fixture.mjs';

test('browser fixtures preserve launch settings without inheriting another session', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'al-fixture-env-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const inherited = Object.freeze({
    HOME: '/fixture/home',
    PATH: '/fixture/bin',
    AGENTLANE_RESOURCE_MODE: 'conserve',
    DISPLAY: ':51',
    LC_ALL: 'en_US.UTF-8',
    NODE_OPTIONS: 'secret-preload',
    API_TOKEN: 'secret-token',
    AGENTLANE_SESSION_FILE: 'secret-session',
    AGENTLANE_STATE_DIR: 'secret-state',
    AGENTLANE_COMPANION_PARENT: 'secret-parent',
    AGENTLANE_EXPECT_BROWSER_ENVIRONMENT: 'secret-environment',
    AGENTLANE_TEST_NATIVE_PROFILE: 'secret-profile',
  });
  const env = await fixtureBrowserEnvironment(profile, inherited);
  assert.equal(env.PATH, inherited.PATH);
  assert.equal(env.DISPLAY, inherited.DISPLAY);
  assert.equal(env.LC_ALL, inherited.LC_ALL);
  assert.equal(env.AGENTLANE_RESOURCE_MODE, 'conserve');
  assert(!Object.values(env).some((value) => value.startsWith('secret-')));
  if (process.platform === 'linux') {
    assert.equal(env.AGENTLANE_TEST_NATIVE_PROFILE, profile);
    assert.equal(env.HOME, join(profile, 'fixture-home'));
  } else assert.equal(env.HOME, inherited.HOME);
});
