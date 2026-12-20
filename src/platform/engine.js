import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, constants, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Chrome for Testing, stable, 19 December 2026. Refresh archive + complete
// extracted-tree digests together. Never take an executable path from a grant.
export const engineVersion = '159.0.8154.112';
const releases = {
  'linux-arm64': [
    'linux-arm64',
    130065932,
    'c9133d3f2ab193c266b6b5611e65d30813c8168896e15d00440df4030757bd00',
    '52ec6880d3038e36c429868a3069937a9b3a5fb34c57b77b82b0afe55096b01f',
  ],
  'linux-x64': [
    'linux64',
    131970436,
    '698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802',
    '23ab085fbe1d9170d72502fa886ddc9ea0f75f22de6d673bf450dac382436638',
  ],
  'darwin-arm64': [
    'mac-arm64',
    105866992,
    '8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54',
    '5b7aff0ec599a15acabd00763e17ecefaf8e8e42886b8def954e0a652d0f68ff',
  ],
  'darwin-x64': [
    'mac-x64',
    112225692,
    '07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8',
    '98e33dd94d85cb2d067ec71e9672dae6d7d9b5ab8d112881aa0d8c7507d99f9e',
  ],
};

export function engineRelease(platform = process.platform, arch = process.arch) {
  const key = platform + '-' + arch;
  if (!Object.hasOwn(releases, key)) throw Error('Unsupported isolated browser platform');
  const [target, bytes, sha256, tree] = releases[key];
  const name = 'chrome-headless-shell-' + target;
  const parent = fileURLToPath(new URL('../../artifacts/isolated/', import.meta.url));
  return Object.freeze({
    target,
    bytes,
    sha256,
    tree,
    name,
    parent,
    path: join(parent, engineVersion + '-' + target),
    url:
      'https://storage.googleapis.com/chrome-for-testing-public/' +
      engineVersion +
      '/' +
      target +
      '/' +
      name +
      '.zip',
  });
}

export async function hashFile(path) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest('hex');
}

export async function hashTree(root) {
  const files = [];
  async function walk(relative) {
    const dir = join(root, relative);
    if (!(await lstat(dir)).isDirectory()) throw Error('Invalid engine directory');
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path);
      else throw Error('Unexpected engine file type');
    }
  }
  await walk('');
  const digest = createHash('sha256');
  for (const path of files.sort()) {
    digest.update(path + '\0' + (await hashFile(join(root, path))) + '\0');
  }
  return digest.digest('hex');
}

export async function verifyEngine(path, tree) {
  if ((await hashTree(path)) !== tree) throw Error('Installed browser integrity check failed');
  const executable = join(path, 'chrome-headless-shell');
  await access(executable, constants.X_OK);
  return executable;
}

// The operator controls the installation and must keep it immutable for the
// worker's lifetime. Coalesce cold starts without caching a failed check.
let ready;
export function isolatedEngine() {
  return (ready ??= (async () => {
    const { path, tree } = engineRelease();
    return verifyEngine(path, tree);
  })().catch(() => {
    ready = undefined;
    throw Object.assign(Error('Pinned isolated browser unavailable'), {
      code: 'ENGINE_UNAVAILABLE',
    });
  }));
}
