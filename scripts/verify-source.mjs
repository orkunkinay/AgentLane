// Verify a distributed source inventory without Git, installation or network access.
import { readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { regularReleaseFile, releasePath } from './release-artifacts.mjs';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function verifySource(root) {
  const read = async (path) => {
    await regularReleaseFile(root, path);
    if ((await lstat(join(root, path))).size > 16 * 1024 * 1024)
      throw Error('Oversized source input');
    return readFile(join(root, path));
  };
  const proof = JSON.parse(await read('source-provenance.json'));
  if (
    !/^[a-f0-9]{40}$/.test(proof.sourceCommit) ||
    proof.sourceDirty !== false ||
    !/^[a-f0-9]{64}$/.test(proof.lockSha256) ||
    !Array.isArray(proof.files) ||
    !proof.files.length ||
    proof.files.length > 4096
  )
    throw Error('Invalid source provenance');
  const seen = new Set();
  let total = 0;
  for (const item of proof.files) {
    if (
      !item ||
      typeof item.path !== 'string' ||
      !releasePath(item.path) ||
      seen.has(item.path) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      item.bytes > 16 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    )
      throw Error('Invalid source inventory');
    seen.add(item.path);
    const bytes = await read(item.path);
    total += bytes.length;
    if (total > 128 * 1024 * 1024 || bytes.length !== item.bytes || digest(bytes) !== item.sha256)
      throw Error('Source differs from provenance');
  }
  if (
    !seen.has('package.json') ||
    !seen.has('package-lock.json') ||
    digest(await read('package-lock.json')) !== proof.lockSha256
  )
    throw Error('Source lock differs from provenance');
  return {
    sourceCommit: proof.sourceCommit,
    files: seen.size,
    bytes: total,
    lockSha256: proof.lockSha256,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error('Supply one source directory');
    console.log(JSON.stringify(await verifySource(resolve(process.argv[2]))));
  } catch {
    process.stderr.write('Source inventory verification failed.\n');
    process.exitCode = 1;
  }
}
