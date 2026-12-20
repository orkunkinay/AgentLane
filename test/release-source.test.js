import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifySource } from '../scripts/verify-source.mjs';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
test('source extraction gate verifies every inventoried byte and lock without Git', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-source-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'));
  const files = {
    'package.json': '{"version":"0.2.0"}',
    'package-lock.json': '{"version":"0.2.0"}',
    'src/main.js': 'void 0;',
  };
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(root, path), bytes);
  const proof = {
    sourceCommit: 'a'.repeat(40),
    sourceDirty: false,
    lockSha256: hash(files['package-lock.json']),
    files: Object.entries(files).map(([path, bytes]) => ({
      path,
      bytes: Buffer.byteLength(bytes),
      sha256: hash(bytes),
    })),
  };
  const save = () => writeFile(join(root, 'source-provenance.json'), JSON.stringify(proof));
  await save();
  assert.equal((await verifySource(root)).files, 3);
  await writeFile(join(root, 'src/main.js'), 'changed');
  await assert.rejects(verifySource(root), /differs/);
  await writeFile(join(root, 'src/main.js'), files['src/main.js']);
  proof.files.push(proof.files[0]);
  await save();
  await assert.rejects(verifySource(root), /inventory/);
  proof.files.pop();
  proof.lockSha256 = '0'.repeat(64);
  await save();
  await assert.rejects(verifySource(root), /lock differs/);
  proof.lockSha256 = hash(files['package-lock.json']);
  const original = proof.files[2].path;
  proof.files[2].path = 'src/../../outside';
  await save();
  await assert.rejects(verifySource(root));
  proof.files[2].path = original;
  await save();
  await rm(join(root, 'src/main.js'));
  await symlink(join(root, 'package.json'), join(root, 'src/main.js'));
  await assert.rejects(verifySource(root), /regular/);
});
test('CI gates the extracted source before browser execution using offline private-home checks', async () => {
  const text = await readFile('.github/workflows/test.yml', 'utf8');
  const begin = text.indexOf('- name: Verify the extracted source distribution without Git');
  const end = text.indexOf('- name: Load the packaged extension', begin);
  assert.ok(begin > 0 && end > begin);
  const step = text.slice(begin, end);
  for (const command of [
    'node scripts/verify-source.mjs "$bundle"',
    'env -i',
    'npm ci --ignore-scripts --offline',
    'npm run build:native',
    'npm run typecheck',
    'npm run check',
    'npm run check:platform',
    'npm run check:site',
    'npm test',
    'npm run format:check',
    'npm run package:extension',
  ])
    assert.ok(step.includes(command), command);
  assert.ok(step.includes('test ! -e "$bundle/.git"'));
});
