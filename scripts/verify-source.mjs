// Run a trusted copy before installation. This proves consistency, not publisher identity.
import { open, lstat, opendir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releasePath } from './release-artifacts.mjs';
import { sourceInventory, sourceLimits, proofName } from './source-inventory.mjs';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const identity = (stat) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
export async function verifySource(root, { expectedRevision } = {}) {
  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== 'string' || !/^[a-f0-9]{40}$/.test(expectedRevision))
  )
    throw Error('Invalid expected source revision');
  const rootStat = await lstat(root, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error('Invalid source root');
  const read = async (path, limit) => {
    const handle = await open(
      join(root, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit))
        throw Error('Source must be a bounded regular file');
      const bytes = Buffer.alloc(Number(before.size));
      let used = 0;
      while (used < bytes.length) {
        const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
        if (!bytesRead) throw Error('Source changed during verification');
        used += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      if (identity(before) !== identity(after)) throw Error('Source changed during verification');
      return bytes;
    } finally {
      await handle.close();
    }
  };
  const encoded = await read(proofName, sourceLimits.proof);
  const proof = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(encoded));
  const inventory = sourceInventory(proof, releasePath);
  if (expectedRevision !== undefined && proof.sourceCommit !== expectedRevision)
    throw Error('Source revision differs');
  if (inventory.total + encoded.length > sourceLimits.total)
    throw Error('Source exceeds total bound');
  const directoryIds = new Map([['', `${rootStat.dev}:${rootStat.ino}`]]);
  async function tree(path = '') {
    const stat = await lstat(join(root, path), { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error('Source directory must be regular');
    const id = `${stat.dev}:${stat.ino}`;
    if (directoryIds.has(path) && directoryIds.get(path) !== id)
      throw Error('Source directory changed');
    directoryIds.set(path, id);
    const expected = inventory.children.get(path);
    let count = 0;
    const directory = await opendir(join(root, path));
    for await (const entry of directory) {
      const type = expected.get(entry.name);
      count++;
      if (!type || count > expected.size) throw Error('Unexpected source tree entry');
      const item = await lstat(join(root, path, entry.name));
      if (
        type === 'directory'
          ? !item.isDirectory() || item.isSymbolicLink()
          : !item.isFile() || item.isSymbolicLink() || item.nlink !== 1
      )
        throw Error('Source tree must contain regular files and directories');
    }
    if (count !== expected.size) throw Error('Missing source tree entry');
    for (const [name, type] of expected)
      if (type === 'directory') await tree(path ? path + '/' + name : name);
  }
  await tree();
  for (const [path, item] of inventory.files) {
    const bytes = await read(path, sourceLimits.member);
    if (bytes.length !== item.bytes || digest(bytes) !== item.sha256)
      throw Error('Source differs from provenance');
    if (path === 'package-lock.json' && digest(bytes) !== proof.lockSha256)
      throw Error('Source lock differs from provenance');
  }
  await tree();
  if (!(await read(proofName, sourceLimits.proof)).equals(encoded))
    throw Error('Source proof changed');
  return {
    sourceCommit: proof.sourceCommit,
    files: inventory.files.size + 1,
    bytes: inventory.total + encoded.length,
    lockSha256: proof.lockSha256,
    revisionMatched: expectedRevision !== undefined,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (!(args.length === 1 || (args.length === 3 && args[1] === '--revision')))
      throw Error('Supply one source directory and optional revision');
    console.log(
      JSON.stringify(await verifySource(resolve(args[0]), { expectedRevision: args[2] })),
    );
  } catch {
    process.stderr.write('Source inventory verification failed.\n');
    process.exitCode = 1;
  }
}
