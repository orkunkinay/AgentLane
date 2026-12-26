import assert from 'node:assert/strict';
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
