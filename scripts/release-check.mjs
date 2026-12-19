import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export function scanSecret(text) {
  return /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bAKIA[A-Z0-9]{16}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/.test(
    text,
  );
}
export async function releaseCheck(root = '.') {
  const pkg = JSON.parse(await readFile(join(root, 'package.json')));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json')));
  if (lock.version !== pkg.version || lock.packages[''].version !== pkg.version)
    throw Error('Release version mismatch');
  const manifest = JSON.parse(await readFile(join(root, 'extension/manifest.json')));
  if (manifest.version !== pkg.version) throw Error('Extension version mismatch');
  const components = [];
  for (const [path, item] of Object.entries(lock.packages)) {
    if (!path) continue;
    if (
      !/^sha512-/.test(item.integrity || '') ||
      !item.resolved?.startsWith('https://registry.npmjs.org/')
    )
      throw Error('Unpinned dependency artifact');
    components.push({
      name: path.split('node_modules/').at(-1),
      version: item.version,
      license: item.license,
      integrity: item.integrity,
    });
  }
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (
      !/^\d+\.\d+\.\d+$/.test(version) ||
      lock.packages['node_modules/' + name]?.version !== version
    )
      throw Error('Direct dependency is not exactly pinned');
  }
  let files = 0;
  for (const dir of ['src', 'extension', 'scripts']) {
    for (const entry of await readdir(join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (/\.(?:js|mjs|json|html|css)$/.test(entry.name)) {
        if (scanSecret(await readFile(join(entry.parentPath, entry.name), 'utf8')))
          throw Error('Potential credential in release source');
        files++;
      }
    }
  }
  return {
    format: 'agentlane-dependency-inventory-1',
    version: pkg.version,
    lockSha256: createHash('sha256')
      .update(await readFile(join(root, 'package-lock.json')))
      .digest('hex'),
    filesScanned: files,
    components,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await releaseCheck();
  const output = resolve(process.env.AGENTLANE_RELEASE_OUTPUT || 'artifacts/release');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'dependencies.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(
    `Release source checks passed, ${report.components.length} dependency artifacts and ${report.filesScanned} source files.`,
  );
}
