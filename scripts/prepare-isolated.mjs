import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { engineRelease, engineVersion, hashFile, verifyEngine } from '../src/platform/engine.js';

const args = process.argv.slice(2);
const check = args.length === 1 && args[0] === '--check';
const offline = args.length === 2 && args[0] === '--archive' && isAbsolute(args[1]);
if (args.length && !check && !offline)
  throw Error(
    'Usage: node scripts/prepare-isolated.mjs [--check | --archive /absolute/browser.zip]',
  );
const release = engineRelease();
async function download() {
  const request = await fetch(release.url, {
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
  });
  if (!request.ok || Number(request.headers.get('content-length')) !== release.bytes)
    throw Error('Unexpected browser response');
  return request.body;
}
async function prepare() {
  const { path, parent, tree } = release;
  const existing = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing || check) return verifyEngine(path, tree);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await lstat(parent)).isDirectory()) throw Error('Invalid browser directory');
  const temp = await mkdtemp(join(parent, '.prepare-'));
  try {
    const zip = join(temp, 'browser.zip');
    let count = 0;
    await pipeline(
      offline ? createReadStream(args[1]) : await download(),
      async function* (source) {
        for await (const part of source) {
          count += part.length;
          if (count > release.bytes) throw Error('Oversized browser archive');
          yield part;
        }
      },
      createWriteStream(zip, { flags: 'wx', mode: 0o600 }),
    );
    if (count !== release.bytes || (await hashFile(zip)) !== release.sha256)
      throw Error('Browser archive integrity check failed');
    execFileSync('/usr/bin/unzip', ['-q', zip, '-d', temp], {
      env: { PATH: '/usr/bin:/bin' },
      timeout: 90000,
      stdio: 'ignore',
    });
    const installed = join(temp, release.name);
    await verifyEngine(installed, tree);
    await rename(installed, path);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
await prepare();
console.log(
  JSON.stringify({
    event: 'browser.verified',
    version: engineVersion,
    target: release.target,
    tree: release.tree,
  }),
);
