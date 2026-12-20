import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseCheck, scanSecret } from '../scripts/release-check.mjs';
test('release source dependencies and credential markers are checked', async () => {
  const result = await releaseCheck();
  assert(result.components.length > 0);
  assert(scanSecret('-----BEGIN ' + 'PRIVATE KEY-----'));
  assert(scanSecret('ghp_' + 'x'.repeat(36)));
  assert(!scanSecret('documentation uses a configured provider key'));
});

test('CycloneDX includes every locked dependency with package identity and SHA512', async () => {
  const { cycloneDx } = await import('../scripts/release-artifacts.mjs');
  const { readFile } = await import('node:fs/promises');
  const lock = JSON.parse(await readFile('package-lock.json'));
  const bom = cycloneDx(lock);
  assert.equal(bom.bomFormat, 'CycloneDX');
  assert.equal(bom.specVersion, '1.6');
  assert.equal(bom.components.length, Object.keys(lock.packages).length - 1);
  assert.equal(new Set(bom.components.map((c) => c['bom-ref'])).size, bom.components.length);
  assert(
    bom.components.every(
      (c) => c.hashes[0].content.length === 128 && c.purl.startsWith('pkg:npm/'),
    ),
  );
});

test('source distribution includes validation, site and type fixtures without ignored private roots', async () => {
  const { releasePath } = await import('../scripts/release-artifacts.mjs');
  for (const path of [
    'test/types/sdk.ts',
    '.github/workflows/test.yml',
    'experiments/benchmark/rig.mjs',
    'docs/EVIDENCE.md',
    'assets/style.css',
    'privacy/index.html',
    'index.html',
    'llms.txt',
    '.prettierrc.json',
    'tsconfig.sdk.json',
    'examples/collect.mjs',
  ])
    assert(releasePath(path), path);
  for (const path of [
    '.env',
    'artifacts/private.png',
    'node_modules/key',
    'profile/Cookies',
    '.git/config',
  ])
    assert(!releasePath(path), path);
});

test('release packaging refuses omitted or changed reviewed sources', async (t) => {
  const { reviewedReleasePaths } = await import('../scripts/release-artifacts.mjs');
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'al-release-tree-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/main.js'), 'export const n = 1;');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  assert.deepEqual(reviewedReleasePaths(root), ['src/main.js']);
  await writeFile(join(root, 'src/untracked.js'), 'export const n = 2;');
  assert.throws(() => reviewedReleasePaths(root), /Commit reviewed/);
  git('add', '.');
  assert.throws(() => reviewedReleasePaths(root), /Commit reviewed/);
  git('commit', '-qm', 'Fixture addition');
  await writeFile(join(root, 'src/main.js'), 'export const n = 3;');
  assert.throws(() => reviewedReleasePaths(root), /Commit reviewed/);
  git('checkout', '--', 'src/main.js');
  await rm(join(root, 'src/main.js'));
  assert.throws(() => reviewedReleasePaths(root), /Commit reviewed/);
});

test('recursive syntax checks include CJS and nested failures while excluding installed dependencies', async (t) => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'al-syntax-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['src', 'extension', 'scripts', 'experiments', 'test', 'examples', 'deploy'])
    await mkdir(join(root, dir));
  for (const file of [
    'package.json',
    'package-lock.json',
    '.prettierrc.json',
    'extension/manifest.json',
  ])
    await writeFile(join(root, file), '{}');
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets/app.js'), 'void 0;');
  await mkdir(join(root, 'src/nested'));
  await mkdir(join(root, 'src/node_modules'));
  await writeFile(join(root, 'src/node_modules/ignored.js'), 'invalid source {{{');
  await writeFile(join(root, 'src/nested/example.cjs'), 'module.exports = 1;');
  const script = resolve('scripts/check.mjs');
  assert.match(
    execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' }),
    /Syntax checked 2 JavaScript/,
  );
  await writeFile(join(root, 'assets/app.js'), 'invalid site script {{{');
  assert.throws(
    () => execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe' }),
    (error) => error.stderr.toString().includes('assets/app.js'),
  );
  await writeFile(join(root, 'assets/app.js'), 'void 0;');
  await writeFile(join(root, 'src/nested/example.cjs'), 'module.exports = {;');
  assert.throws(() => execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe' }));
});

test('source paths reject symlinked files and parent directories and ancestor repositories', async (t) => {
  const { regularReleaseFile, reviewedReleasePaths } =
    await import('../scripts/release-artifacts.mjs');
  const { mkdtemp, mkdir, writeFile, rm, symlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'al-release-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'actual'));
  await writeFile(join(root, 'actual/file.js'), 'export const n=1;');
  await regularReleaseFile(root, 'actual/file.js');
  await symlink(join(root, 'actual/file.js'), join(root, 'linked.js'));
  await symlink(join(root, 'actual'), join(root, 'linked-directory'));
  await assert.rejects(regularReleaseFile(root, 'linked.js'), /regular/);
  await assert.rejects(regularReleaseFile(root, 'linked-directory/file.js'), /regular/);
  await assert.rejects(regularReleaseFile(root, '../outside'), /Invalid/);
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.throws(() => reviewedReleasePaths(join(root, 'actual')), /own repository root/);
});
