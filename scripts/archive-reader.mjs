import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { accessSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';

const memberLimit = 16 * 1024 * 1024;
const totalLimit = 128 * 1024 * 1024;
export function validArchiveName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    !name.startsWith('/') &&
    !name.startsWith('-') &&
    !/^[a-z]:/i.test(name) &&
    !/[\\?*\[\]\x00-\x1f\x7f]/.test(name) &&
    name.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}
export function archiveReaderAvailable() {
  try {
    accessSync(process.env.AGENTLANE_ARCHIVE_PYTHON || '/usr/bin/python3', constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
export async function* archiveMembers(path) {
  if (typeof path !== 'string' || !path || path.includes('\0'))
    throw Error('Cannot read archive member within scan bounds');
  const child = spawn(
    process.env.AGENTLANE_ARCHIVE_PYTHON || '/usr/bin/python3',
    ['-I', '-S', '-B', fileURLToPath(new URL('./archive-reader.py', import.meta.url)), path],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let spawnFailed = false;
  child.on('error', () => {
    spawnFailed = true;
  });
  const closed = new Promise((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  // An early return from the consumer can leave stdout paused with unread
  // member bytes. Killing the producer alone does not release that pipe, and
  // ChildProcess 'close' waits for its stdio streams.
  const stop = () => {
    child.stdout.destroy();
    child.kill('SIGKILL');
  };
  const timer = setTimeout(stop, 60000);
  timer.unref();
  const iterator = child.stdout[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0),
    offset = 0,
    finished = false;
  async function take(size, allowEnd = false) {
    const bytes = Buffer.allocUnsafe(size);
    let copied = 0;
    while (copied < size) {
      if (offset === chunk.length) {
        const next = await iterator.next();
        if (next.done) {
          if (allowEnd && copied === 0) return null;
          throw Error('incomplete');
        }
        chunk = next.value;
        offset = 0;
      }
      const count = Math.min(size - copied, chunk.length - offset);
      chunk.copy(bytes, copied, offset, offset + count);
      offset += count;
      copied += count;
    }
    return bytes;
  }
  try {
    const names = new Set();
    let total = 0,
      metadata = 0;
    for (;;) {
      const header = await take(8);
      const nameSize = header.readUInt32BE(0),
        size = header.readUInt32BE(4);
      if (nameSize === 0 && size === 0) {
        if ((await take(1, true)) !== null) throw Error('trailing');
        break;
      }
      if (nameSize < 1 || nameSize > 4096 || size > memberLimit || names.size >= 4096)
        throw Error('bounds');
      total += size;
      metadata += nameSize;
      if (total > totalLimit || metadata > 1024 * 1024) throw Error('bounds');
      const name = new TextDecoder('utf-8', { fatal: true }).decode(await take(nameSize));
      if (!validArchiveName(name) || names.has(name)) throw Error('name');
      names.add(name);
      yield { name, bytes: await take(size) };
    }
    const result = await closed;
    if (spawnFailed || result.code !== 0 || !names.size) throw Error('reader failed');
    finished = true;
  } catch {
    throw Error('Cannot read archive member within scan bounds');
  } finally {
    clearTimeout(timer);
    if (!finished) stop();
    await closed;
  }
}

export async function verifyArchive(path, inventory) {
  if (
    !Array.isArray(inventory) ||
    !inventory.length ||
    inventory.length > 4096 ||
    new Set(inventory.map((item) => item.path)).size !== inventory.length
  )
    throw Error('Invalid archive inventory');
  for (const item of inventory)
    if (
      !validArchiveName(item.path) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      item.bytes > memberLimit ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    )
      throw Error('Invalid archive inventory');
  let index = 0;
  for await (const { name, bytes } of archiveMembers(path)) {
    const expected = inventory[index++];
    if (!expected || name !== expected.path) throw Error('Source archive members differ');
    if (
      bytes.length !== expected.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== expected.sha256
    )
      throw Error('Archive digest differs');
  }
  if (index !== inventory.length) throw Error('Source archive members differ');
}
