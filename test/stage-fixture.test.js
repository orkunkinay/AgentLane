import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copyFixtureSources, stageExtension } from '../experiments/stage-fixture.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'al-stage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = join(root, 'extension');
  await mkdir(bundle);
  const untouched = join(root, 'original');
  await writeFile(untouched, 'original');
  return { root, bundle, untouched, destination: join(root, 'copy') };
}

test('worker instrumentation is appended only to a new private copy', async (t) => {
  const { bundle, destination } = await fixture(t);
  await writeFile(join(bundle, 'worker.js'), 'source');
  await stageExtension(bundle, destination, ' + hook');
  assert.equal(await readFile(join(bundle, 'worker.js'), 'utf8'), 'source');
  assert.equal(await readFile(join(destination, 'worker.js'), 'utf8'), 'source + hook');
  await assert.rejects(stageExtension(bundle, destination, ' again'), { code: 'EEXIST' });
  assert.equal(await readFile(join(destination, 'worker.js'), 'utf8'), 'source + hook');
});

test('a linked worker cannot direct instrumentation back into its source', async (t) => {
  const { bundle, untouched, destination } = await fixture(t);
  await symlink(untouched, join(bundle, 'worker.js'));
  await assert.rejects(stageExtension(bundle, destination, ' + hook'), /regular files/);
  assert.equal(await readFile(untouched, 'utf8'), 'original');
});

test('reject linked roots and missing workers without creating a substitute', async (t) => {
  const { root, bundle, destination } = await fixture(t);
  const alias = join(root, 'alias');
  await symlink(bundle, alias, 'dir');
  await assert.rejects(stageExtension(alias, destination, 'hook'), /source directory/);
  await assert.rejects(stageExtension(bundle, destination, 'hook'), { code: 'ENOENT' });
  await assert.rejects(readFile(join(destination, 'worker.js')), { code: 'ENOENT' });
});

test('nested links are refused before a benchmark can patch the host source', async (t) => {
  const { root, untouched, destination } = await fixture(t);
  await mkdir(destination);
  await mkdir(join(root, 'src'));
  await symlink(untouched, join(root, 'src/native-host.js'));
  await assert.rejects(copyFixtureSources(root, destination), /regular files/);
  assert.equal(await readFile(untouched, 'utf8'), 'original');
});

test('evidence distinguishes copied bytes, extra files and the loaded worker', async (t) => {
  const { root, bundle, destination } = await fixture(t);
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(bundle, 'worker.js'), 'original');
  await writeFile(join(bundle, 'manifest.json'), '{"version":"0.1.1","name":"PRIVATE"}');
  await mkdir(join(bundle, 'icons'));
  await writeFile(join(bundle, 'icons/icon-16.png'), 'image');
  await writeFile(join(bundle, 'PRIVATE'), 'other');
  const stage = (path, hook) => stageExtension(bundle, path, hook, { record: true });
  const first = await stage(destination, ' hook');
  assert.equal(first.version, '0.1.1');
  assert.equal(first.memberHashes['worker.js'], sha('original'));
  assert.equal(first.memberHashes['icons/icon-16.png'], sha('image'));
  assert.equal(first.instrumentedWorkerSha256, sha('original hook'));
  assert.equal(first.additionalFiles, 1);
  assert(!JSON.stringify(first).includes('PRIVATE'));
  assert(!JSON.stringify(first).includes(root));
  const second = await stage(join(root, 'second'), ' different');
  assert.equal(first.treeSha256, second.treeSha256);
  assert.notEqual(first.instrumentedWorkerSha256, second.instrumentedWorkerSha256);
  await writeFile(join(bundle, 'PRIVATE'), 'changed');
  const changed = await stage(join(root, 'third'), ' hook');
  assert.notEqual(first.treeSha256, changed.treeSha256);
  assert.deepEqual(first.memberHashes, changed.memberHashes);
});
