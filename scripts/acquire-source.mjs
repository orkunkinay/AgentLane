// Run from a separately trusted checkout. The digest and revision must be
// obtained independently of the archive and its containing download page.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { archiveMembers } from './archive-reader.mjs';
import { verifySource } from './verify-source.mjs';
import { isEntrypoint } from './entrypoint.mjs';

const maxZip = 16 * 1024 * 1024;
async function readZip(input) {
  if (isAbsolute(input)) {
    const handle = await open(
      input,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxZip) throw Error('ZIP_SIZE');
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size) throw Error('ZIP_CHANGED');
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
  const url = new URL(input);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    throw Error('TRUSTED_HTTPS_REQUIRED');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45000) });
  if (!response.ok || !response.body) throw Error('DOWNLOAD_HTTP_' + response.status);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxZip) throw Error('ZIP_SIZE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function acquireSource(input, digest, revision, destination) {
  if (
    !/^[a-f0-9]{64}$/.test(digest) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !isAbsolute(destination) ||
    resolve(destination) !== destination
  )
    throw Error('INVALID_ACQUISITION_ARGUMENTS');
  const bytes = await readZip(input);
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('ZIP_DIGEST');
  const staged = await mkdtemp(join(dirname(destination), '.agentlane-archive-'));
  let created = false;
  try {
    const path = join(staged, 'source.zip');
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
    await mkdir(destination, { mode: 0o700 });
    created = true;
    for await (const member of archiveMembers(path)) {
      const target = join(destination, member.name);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, member.bytes, { mode: 0o600, flag: 'wx' });
    }
    const result = await verifySource(destination, { expectedRevision: revision });
    return { ...result, archiveSha256: digest, destination };
  } catch (error) {
    if (created) await rm(destination, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}
if (isEntrypoint(import.meta)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4) throw Error('INVALID_ACQUISITION_ARGUMENTS');
    console.log(JSON.stringify(await acquireSource(...args)));
  } catch (error) {
    const classified =
      /^(?:ZIP_(?:SIZE|CHANGED|DIGEST)|TRUSTED_HTTPS_REQUIRED|DOWNLOAD_HTTP_\d{3}|INVALID_ACQUISITION_ARGUMENTS)$/.test(
        error.message,
      );
    console.error(
      JSON.stringify({ state: 'blocked', code: classified ? error.message : 'ACQUISITION_FAILED' }),
    );
    process.exitCode = 2;
  }
}
