import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, mkdir, rm, symlink, writeFile, chmod } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { engineRelease, engineVersion, hashTree, verifyEngine } from '../src/platform/engine.js';
import { safeError } from '../src/platform/failures.js';

test('isolated engines are exact HTTPS releases with distinct archive and tree pins', () => {
  assert.match(engineVersion, /^\d+\.\d+\.\d+\.\d+$/);
  const hashes = new Set();
  for (const platform of ['linux', 'darwin']) {
    for (const arch of ['x64', 'arm64']) {
      const release = engineRelease(platform, arch);
      assert.equal(new URL(release.url).origin, 'https://storage.googleapis.com');
      assert.equal(
        new URL(release.url).pathname,
        '/chrome-for-testing-public/' +
          engineVersion +
          '/' +
          release.target +
          '/' +
          release.name +
          '.zip',
      );
      assert.ok(release.bytes > 0 && release.bytes < 256 * 1024 * 1024);
      for (const digest of [release.sha256, release.tree]) {
        assert.match(digest, /^[a-f0-9]{64}$/);
        hashes.add(digest);
      }
    }
  }
  assert.equal(hashes.size, 8);
  for (const arch of ['ia32', 'amd64', '../x64']) assert.throws(() => engineRelease('linux', arch));
  const e = safeError({ code: 'ENGINE_UNAVAILABLE', message: 'DO_NOT_ECHO' });
  assert.equal(e.code, 'ENGINE_UNAVAILABLE');
  assert.match(e.details.recovery, /prepare-isolated/);
  assert.doesNotMatch(JSON.stringify(e), /DO_NOT_ECHO/);
});

test('installed engine integrity includes libraries, executable permissions and paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'engine-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const exe = join(root, 'chrome-headless-shell');
  const library = join(root, 'data', 'strings.pak');
  await mkdir(join(root, 'data'));
  await writeFile(exe, 'fixture', { mode: 0o700 });
  await writeFile(library, 'included');
  const expected = await hashTree(root);
  assert.equal(await verifyEngine(root, expected), exe);
  await chmod(exe, 0o600);
  await assert.rejects(verifyEngine(root, expected));
  await chmod(exe, 0o700);
  await writeFile(library, 'changed');
  await assert.rejects(verifyEngine(root, expected), /integrity/);
  await rm(library);
  await writeFile(join(root, 'strings.pak'), 'included');
  await assert.rejects(verifyEngine(root, expected), /integrity/);
  await symlink(exe, library);
  await assert.rejects(hashTree(root), /file type/);
});
test('installer rejects unpinned input before extraction and leaves no engine', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'prepare-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { copyFile, readdir } = await import('node:fs/promises');
  await mkdir(join(root, 'src/platform'), { recursive: true });
  await mkdir(join(root, 'scripts'));
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  for (const file of ['scripts/prepare-isolated.mjs', 'src/platform/engine.js'])
    await copyFile(file, join(root, file));
  const bad = join(root, 'not-an-engine.zip');
  await writeFile(bad, 'this fixture is not a browser');
  const run = (...args) =>
    promisify(execFile)(process.execPath, ['scripts/prepare-isolated.mjs', ...args], { cwd: root });
  await assert.rejects(run('--archive', bad), /integrity/);
  await assert.rejects(run('--check'));
  assert.deepEqual(await readdir(join(root, 'artifacts/isolated')), []);
});

test('selected-tab refusal retains human recovery without leaking browser details', () => {
  const failure = safeError({ code: 'BACKGROUND_TAB_REQUIRED', message: 'DO_NOT_ECHO' });
  assert.equal(failure.code, 'BACKGROUND_TAB_REQUIRED');
  assert.equal(failure.details.mayHaveExecuted, false);
  assert.equal(failure.details.humanActionRequired, true);
  assert.equal(failure.details.retrySafe, false);
  assert.match(failure.details.recovery, /blank AgentLane tab/);
  assert.doesNotMatch(JSON.stringify(failure.details), /DO_NOT_ECHO/);
});
