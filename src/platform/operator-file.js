import { openSync, closeSync, readSync, fstatSync, constants } from 'node:fs';
import { parseBoundedJSON } from './worker.js';
export function read(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536) throw Error('Configuration file too large');
    const buffer = Buffer.alloc(65537);
    let used = 0,
      n;
    while (used < buffer.length && (n = readSync(fd, buffer, used, buffer.length - used, null)))
      used += n;
    if (used > 65536) throw Error('Configuration file too large');
    return parseBoundedJSON(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)),
    );
  } finally {
    closeSync(fd);
  }
}
