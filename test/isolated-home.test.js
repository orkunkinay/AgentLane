import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { launchFixture } from '../src/platform/isolated.js';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'isolated-home-test-'));
  const original = {
    TMPDIR: process.env.TMPDIR,
    AGENTLANE_WORKER_TMPFS: process.env.AGENTLANE_WORKER_TMPFS,
  };
  process.env.TMPDIR = root;
  delete process.env.AGENTLANE_WORKER_TMPFS;
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}
const start = () => launchFixture({ origin: 'http://127.0.0.1:9999' });
test('standalone Chromium receives an independent scratch home, joined cleanup leaves no fixture data', async (t) => {
  const root = temp(t);
  const homes = new Set();
  t.mock.method(chromium, 'launch', async ({ env }) => {
    assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH', 'TMPDIR']);
    assert.equal(dirname(env.HOME), root);
    assert.equal(env.TMPDIR, env.HOME);
    assert.equal(lstatSync(env.HOME).mode & 0o077, 0);
    homes.add(env.HOME);
    writeFileSync(join(env.HOME, 'marker'), 'synthetic scratch data');
    return {
      newContext() {
        throw Error('controlled setup end');
      },
      async close() {
        assert.equal(readFileSync(join(env.HOME, 'marker'), 'utf8'), 'synthetic scratch data');
      },
    };
  });
  const calls = await Promise.allSettled([start(), start()]);
  assert.equal(homes.size, 2);
  assert(calls.every((item) => item.reason?.message === 'controlled setup end'));
  assert.deepEqual(readdirSync(root), []);
});

test('a replacement scratch directory is not removed on close', async (t) => {
  const root = temp(t);
  const original = join(root, 'original');
  t.mock.method(chromium, 'launch', async ({ env }) => ({
    newContext() {
      throw Error('controlled setup end');
    },
    close() {
      renameSync(env.HOME, original);
      writeFileSync(join(original, 'preserved'), 'owned by fixture');
      symlinkSync(original, env.HOME);
    },
  }));
  await assert.rejects(start(), { code: 'BROWSER_CLEANUP_FAILED' });
  assert.equal(readFileSync(join(original, 'preserved'), 'utf8'), 'owned by fixture');
  assert.equal(readdirSync(root).length, 2);
});

test('failed launch removes only an empty owned home and preserves possible live data', async (t) => {
  const root = temp(t);
  let busy = false;
  t.mock.method(chromium, 'launch', async ({ env }) => {
    if (busy) writeFileSync(join(env.HOME, 'in-use'), 'still live');
    throw Error('controlled failure');
  });
  await assert.rejects(start(), { code: 'BROWSER_LAUNCH_FAILED' });
  assert.deepEqual(readdirSync(root), []);
  busy = true;
  await assert.rejects(start(), { code: 'BROWSER_LAUNCH_FAILED' });
  const [left] = readdirSync(root);
  assert.equal(readFileSync(join(root, left, 'in-use'), 'utf8'), 'still live');
});

test('the tenant mode cannot select another directory or a shared temporary root', async (t) => {
  const root = temp(t);
  const launch = t.mock.method(chromium, 'launch', async () => assert.fail('unexpected launch'));
  for (const value of ['', '0', '1', root]) {
    process.env.AGENTLANE_WORKER_TMPFS = value;
    await assert.rejects(start(), /private worker tmpfs/);
  }
  assert.equal(launch.mock.callCount(), 0);
  assert.deepEqual(readdirSync(root), []);
  delete process.env.AGENTLANE_WORKER_TMPFS;
  process.env.TMPDIR = 'relative';
  await assert.rejects(start(), /absolute worker/);
  assert.equal(launch.mock.callCount(), 0);
});
