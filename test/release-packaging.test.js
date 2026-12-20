import test from 'node:test';
import { archiveReaderAvailable } from '../scripts/archive-reader.mjs';
import { extensionFiles } from '../scripts/extension-files.mjs';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  cp,
  copyFile,
  readFile,
  writeFile,
  rm,
  symlink,
  readdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

test('extracted extension uses its own provenance inside another repository and rejects altered or linked sources', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'al-package-fixture-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: parent });
  await writeFile(join(parent, '.gitignore'), '*/\n');
  execFileSync('git', ['add', '.gitignore'], { cwd: parent });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'Outer fixture',
    ],
    { cwd: parent },
  );
  const root = join(parent, 'extracted');
  await mkdir(join(root, 'scripts'), { recursive: true });
  await cp('extension', join(root, 'extension'), { recursive: true });
  for (const file of ['package.json', 'package-lock.json']) await copyFile(file, join(root, file));
  for (const file of [
    'package-extension.mjs',
    'extension-files.mjs',
    'release-artifacts.mjs',
    'entrypoint.mjs',
    'release-git.mjs',
    'source-inventory.mjs',
    'release-check.mjs',
    'archive-reader.mjs',
    'archive-reader.py',
  ])
    await copyFile(join('scripts', file), join(root, 'scripts', file));
  const files = [];
  for (const file of [
    'package.json',
    'package-lock.json',
    ...(await readdir(join(root, 'extension'), { recursive: true })).map(
      (name) => 'extension/' + name,
    ),
  ]) {
    try {
      const bytes = await readFile(join(root, file));
      files.push({ path: file, sha256: createHash('sha256').update(bytes).digest('hex') });
    } catch (error) {
      if (error.code !== 'EISDIR') throw error;
    }
  }
  const provenance = { sourceCommit: 'a'.repeat(40), sourceDirty: false, files };
  await writeFile(join(root, 'source-provenance.json'), JSON.stringify(provenance));
  const build = (name, tz = 'UTC', extra = {}) =>
    execFileSync(process.execPath, ['scripts/package-extension.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        TZ: tz,
        AGENTLANE_ARCHIVE_PYTHON: '/nonexistent-agentlane-python',
        AGENTLANE_PACKAGE_OUTPUT: join(parent, name),
        ...extra,
      },
      stdio: 'pipe',
    });
  build('isolated', 'UTC', { GIT_DIR: join(parent, '.git'), GIT_WORK_TREE: root });
  const isolated = JSON.parse(await readFile(join(parent, 'isolated/build-info.json')));
  assert.equal(isolated.sourceCommit, provenance.sourceCommit);
  assert.equal(isolated.sourceDirty, false);
  build('first');
  build('second', 'Pacific/Honolulu');
  const first = JSON.parse(await readFile(join(parent, 'first/build-info.json')));
  const second = JSON.parse(await readFile(join(parent, 'second/build-info.json')));
  assert.equal(first.sourceCommit, provenance.sourceCommit);
  assert.equal(first.sourceDirty, false);
  assert.equal(first.sha256, second.sha256);
  const names = execFileSync(
    'unzip',
    ['-Z1', join(parent, 'first', `agentlane-${first.version}.zip`)],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  assert.deepEqual(names, [...names].sort());
  assert.deepEqual(names, extensionFiles);
  await writeFile(join(root, 'extension/semantic.js'), '// modified fixture');
  assert.throws(() => build('tampered'));
  await copyFile('extension/semantic.js', join(root, 'extension/semantic.js'));
  await rm(join(root, 'extension/semantic.js'));
  await symlink(resolve('extension/semantic.js'), join(root, 'extension/semantic.js'));
  assert.throws(() => build('symlink'));
  await rm(join(root, 'extension/semantic.js'));
  await copyFile('extension/semantic.js', join(root, 'extension/semantic.js'));
  await rm(join(root, 'source-provenance.json'));
  assert.throws(() => build('missing-provenance'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fixture@example.invalid'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'Fixture'], { cwd: root });
  build('clean');
  assert.equal(
    JSON.parse(await readFile(join(parent, 'clean/build-info.json'))).sourceDirty,
    false,
  );
  await writeFile(join(root, 'unrelated.txt'), 'Human work remains untouched');
  build('dirty');
  assert.equal(JSON.parse(await readFile(join(parent, 'dirty/build-info.json'))).sourceDirty, true);
  assert.equal(await readFile(join(root, 'unrelated.txt'), 'utf8'), 'Human work remains untouched');
  assert.deepEqual(
    (await readdir(join(parent, 'dirty'))).sort(),
    [
      `agentlane-${first.version}.zip`,
      `agentlane-${first.version}.zip.sha256`,
      'build-info.json',
    ].sort(),
  );
});

test(
  'clean source archives reproduce notices and member order and preserve a prior archive on failure',
  { skip: !archiveReaderAvailable() },
  async (t) => {
    const { buildRelease, regularReleaseFile } = await import('../scripts/release-artifacts.mjs');
    const parent = await mkdtemp(join(tmpdir(), 'al-source-fixture-'));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const root = join(parent, 'repo');
    await mkdir(root);
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    for (const dir of ['src', 'extension', 'scripts', 'node_modules/fixture'])
      await mkdir(join(root, dir), { recursive: true });
    const pkg = { name: 'fixture', version: '0.2.0', dependencies: { fixture: '1.0.0' } };
    const lock = {
      name: 'fixture',
      version: '0.2.0',
      packages: {
        '': pkg,
        'node_modules/fixture': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz',
          integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
          license: 'MIT',
        },
      },
    };
    for (const [file, value] of [
      ['package.json', pkg],
      ['package-lock.json', lock],
      ['extension/manifest.json', { version: '0.2.0' }],
      ['node_modules/fixture/package.json', { name: 'fixture', version: '1.0.0' }],
    ])
      await writeFile(join(root, file), JSON.stringify(value));
    await writeFile(join(root, '.gitignore'), 'node_modules/\n');
    await writeFile(join(root, 'node_modules/fixture/LICENSE'), 'MIT fixture notice');
    await writeFile(join(root, 'extension/scoped.js'), 'export const fixture = true;');
    git('add', '.');
    git('commit', '-qm', 'Fixture');
    const a = await buildRelease(root, join(parent, 'first'));
    await writeFile(join(root, 'unrelated.txt'), 'Preserved human scratch file');
    const b = await buildRelease(root, join(parent, 'second'));
    const extraction = join(parent, 'verified-extraction');
    await mkdir(extraction);
    execFileSync('unzip', ['-q', join(parent, 'first', a.archive), '-d', extraction]);
    const { verifySource } = await import('../scripts/verify-source.mjs');
    assert.equal(
      (await verifySource(extraction, { expectedRevision: a.sourceCommit })).files,
      a.files.length,
    );
    const proof = JSON.parse(await readFile(join(extraction, 'source-provenance.json')));
    assert.equal(proof.format, 2);
    assert.deepEqual(proof.generated.map((item) => item.path).sort(), [
      'THIRD-PARTY-NOTICES.txt',
      'sbom.cdx.json',
    ]);
    await writeFile(join(extraction, 'sbom.cdx.json'), 'tampered');
    await assert.rejects(verifySource(extraction), /differs/);
    assert.equal(b.checkoutDirty, true);
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.sourceDirty, false);
    assert.equal(
      await readFile(join(parent, 'first/THIRD-PARTY-NOTICES.txt'), 'utf8'),
      await readFile(join(parent, 'second/THIRD-PARTY-NOTICES.txt'), 'utf8'),
    );
    const archive = join(parent, 'first', a.archive);
    const names = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(names, [...names].sort());
    const privateFixture = 'SYNTHETIC_PRIVATE_SYMLINK_CONTENT';
    const outside = join(parent, 'outside-source.txt');
    await writeFile(outside, privateFixture);
    await symlink(outside, join(root, 'src/linked.js'));
    git('add', '.');
    git('commit', '-qm', 'Linked fixture');
    await assert.rejects(
      regularReleaseFile(root, 'src/linked.js'),
      /regular files and directories/,
    );
    await assert.rejects(
      buildRelease(root, join(parent, 'first')),
      /regular files and directories|Unsupported filesystem entry in release scan/,
    );
    assert(!execFileSync('unzip', ['-p', archive]).includes(Buffer.from(privateFixture)));
    assert(
      !execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
        .split('\n')
        .includes('src/linked.js'),
    );
    assert.equal(
      createHash('sha256')
        .update(await readFile(archive))
        .digest('hex'),
      a.sha256,
    );
    assert(!(await readdir(join(parent, 'first'))).some((name) => name.startsWith('.agentlane-')));
    git('rm', 'src/linked.js');
    git('commit', '-qm', 'Remove linked fixture');
    await mkdir(join(root, 'src'), { recursive: true });
    await rm(join(root, 'node_modules/fixture/LICENSE'));
    await mkdir(join(root, 'node_modules/fixture/LICENSE'));
    await assert.rejects(buildRelease(root, join(parent, 'first')), /notice missing/);
    await rm(join(root, 'node_modules/fixture/LICENSE'), { recursive: true });
    await symlink(join(root, 'extension/scoped.js'), join(root, 'node_modules/fixture/LICENSE'));
    await assert.rejects(buildRelease(root, join(parent, 'first')), /notice must be a regular/);
  },
);
