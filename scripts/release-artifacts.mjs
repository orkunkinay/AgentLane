import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  copyFile,
  chmod,
  utimes,
  rm,
  lstat,
  realpath,
  rename,
} from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { releaseCheck, scanSecret } from './release-check.mjs';
export function releasePath(path) {
  return (
    /^(?:src|extension|scripts|native|integrations|skills|docs|deploy|examples|test|experiments|assets|privacy|\.github)\//.test(
      path,
    ) ||
    /^(?:package(?:-lock)?\.json|LICENSE|README\.md|SECURITY\.md|CONTRIBUTING\.md|CHANGELOG\.md|AGENTS\.md|index\.html|llms\.txt|tsconfig[^/]*\.json|\.prettierrc\.json|\.prettierignore|\.gitignore|\.nojekyll)$/.test(
      path,
    )
  );
}
export async function regularReleaseFile(root, path) {
  if (
    typeof path !== 'string' ||
    path.startsWith('/') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error('Invalid release path');
  const parts = path.split('/');
  for (let index = 0; index < parts.length; index++) {
    const info = await lstat(join(root, ...parts.slice(0, index + 1)));
    if (
      info.isSymbolicLink() ||
      (index === parts.length - 1 ? !info.isFile() : !info.isDirectory())
    )
      throw Error('Release source must contain regular files and directories');
  }
}
export function reviewedReleasePaths(root) {
  const list = (args) =>
    execFileSync('git', args, { cwd: root }).toString().split('\0').filter(Boolean);
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  if (realpathSync(top) !== realpathSync(root))
    throw Error('Source release requires its own repository root');
  const changed = list(['diff', '--name-only', '-z', 'HEAD']).filter(releasePath);
  const untracked = list(['ls-files', '--others', '--exclude-standard', '-z']).filter(releasePath);
  if (changed.length || untracked.length)
    throw Error('Commit reviewed release files before packaging');
  return list(['ls-files', '-z']).filter(releasePath).sort();
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function cycloneDx(lock) {
  const entries = Object.entries(lock.packages).filter(([path]) => path);
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: lock.name,
        version: lock.version,
        'bom-ref': 'agentlane',
      },
    },
    components: entries.map(([path, p]) => {
      const name = path.split('node_modules/').at(-1);
      return {
        type: 'library',
        name,
        version: p.version,
        'bom-ref': path,
        purl: `pkg:npm/${name.startsWith('@') ? '%40' + name.slice(1) : name}@${p.version}`,
        hashes: [
          { alg: 'SHA-512', content: Buffer.from(p.integrity.slice(7), 'base64').toString('hex') },
        ],
        ...(p.license ? { licenses: [{ expression: p.license }] } : {}),
        properties: [{ name: 'agentlane:lock-path', value: path }],
      };
    }),
  };
}
export async function buildRelease(root = '.', output = 'artifacts/release') {
  root = await realpath(root);
  output = resolve(output);
  const checked = await releaseCheck(root);
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json')));
  const paths = reviewedReleasePaths(root);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (!paths.includes('extension/scoped.js'))
    throw Error('Commit reviewed scoped extension before release');
  const staging = await mkdtemp(join(tmpdir(), 'agentlane-release-'));
  await mkdir(output, { recursive: true });
  const archiveDirectory = await mkdtemp(join(output, '.agentlane-source-'));
  try {
    const inventory = [];
    for (const path of paths) {
      await regularReleaseFile(root, path);
      const source = join(root, path);
      const bytes = await readFile(source);
      if (scanSecret(bytes.toString('utf8')))
        throw Error('Potential credential in release distribution');
      const target = join(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
      await chmod(target, 0o644);
      await utimes(target, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
      inventory.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    }
    const notices = [];
    for (const [path, item] of Object.entries(lock.packages)) {
      if (!path) continue;
      let installed;
      try {
        installed = JSON.parse(await readFile(join(root, path, 'package.json')));
      } catch (error) {
        const compatible = (values, actual) =>
          !values ||
          (values.every((v) => v.startsWith('!'))
            ? !values.includes('!' + actual)
            : values.includes(actual));
        if (
          error.code === 'ENOENT' &&
          item.optional &&
          (!compatible(item.os, process.platform) || !compatible(item.cpu, process.arch))
        ) {
          notices.push(
            `Optional dependency ${path} ${item.version} is not installed on ${process.platform}/${process.arch}. It is not redistributed. Lockfile declares license ${item.license || 'unknown'}.`,
          );
          continue;
        }
        throw error;
      }
      if (installed.version !== item.version) throw Error('Installed dependency differs from lock');
      const { readdir } = await import('node:fs/promises');
      const names = (await readdir(join(root, path)))
        .filter((n) => /^(?:licen[cs]e|copying|notice)(?:\.|$)/i.test(n))
        .sort();
      let noticeFiles = 0;
      for (const name of names) {
        const info = await lstat(join(root, path, name));
        if (info.isSymbolicLink()) throw Error('Dependency license notice must be a regular file');
        if (!info.isFile()) continue;
        noticeFiles++;
        notices.push(
          `Dependency ${path} ${item.version}\nFile ${name}\n\n${await readFile(join(root, path, name), 'utf8')}`,
        );
      }
      if (!noticeFiles) throw Error('Dependency license notice missing');
    }
    reviewedReleasePaths(root);
    if (
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== commit
    )
      throw Error('Source commit changed during release build');
    const provenance = {
      files: inventory,
      sourceCommit: commit,
      sourceDirty: false,
      lockSha256: checked.lockSha256,
    };
    await writeFile(
      join(output, 'source-provenance.json'),
      JSON.stringify(provenance, null, 2) + '\n',
    );
    const sbom = JSON.stringify(cycloneDx(lock), null, 2) + '\n';
    await writeFile(join(output, 'sbom.cdx.json'), sbom);
    await writeFile(
      join(output, 'THIRD-PARTY-NOTICES.txt'),
      notices.join('\n\n--------------------\n\n') + '\n',
    );
    // Include the actual notices and SBOM beside the source inside the archive.
    for (const name of ['sbom.cdx.json', 'THIRD-PARTY-NOTICES.txt', 'source-provenance.json']) {
      const bytes = await readFile(join(output, name));
      await copyFile(join(output, name), join(staging, name));
      await chmod(join(staging, name), 0o644);
      await utimes(
        join(staging, name),
        new Date('2026-01-01T00:00:00Z'),
        new Date('2026-01-01T00:00:00Z'),
      );
      inventory.push({ path: name, bytes: bytes.length, sha256: digest(bytes) });
    }
    const members = inventory.map((x) => x.path).sort();
    const archive = join(output, `agentlane-source-${lock.version}.zip`);
    const pendingArchive = join(archiveDirectory, 'source.zip');
    execFileSync('zip', ['-X', '-q', pendingArchive, ...members], {
      cwd: staging,
      env: { ...process.env, TZ: 'UTC' },
    });
    const actual = execFileSync('unzip', ['-Z1', pendingArchive], { encoding: 'utf8' })
      .trim()
      .split('\n');
    if (JSON.stringify(actual) !== JSON.stringify(members))
      throw Error('Source archive members differ');
    for (const item of inventory)
      if (
        digest(
          execFileSync('unzip', ['-p', pendingArchive, item.path], { maxBuffer: 16 * 1024 * 1024 }),
        ) !== item.sha256
      )
        throw Error('Archive digest differs');
    await rename(pendingArchive, archive);
    const report = {
      version: lock.version,
      sourceCommit: commit,
      sourceDirty: false,
      checkoutDirty: !!execFileSync('git', ['status', '--porcelain'], {
        cwd: root,
        encoding: 'utf8',
      }).trim(),
      archive: archive.split('/').at(-1),
      sha256: digest(await readFile(archive)),
      lockSha256: checked.lockSha256,
      files: inventory,
    };
    await writeFile(join(output, 'source-manifest.json'), JSON.stringify(report, null, 2) + '\n');
    return report;
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(archiveDirectory, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await buildRelease(
    '.',
    process.env.AGENTLANE_RELEASE_OUTPUT || 'artifacts/release',
  );
  console.log(`${report.archive} ${report.sha256} ${report.files.length} files`);
}
