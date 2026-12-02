import {
  constants,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  fstatSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
function parent(path) {
  const dir = lstatSync(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077)
    throw Error('Use an owner-only directory for the capture grant.');
}
export function grantCapture(path, target) {
  parent(path);
  writeFileSync(
    path,
    JSON.stringify({
      kind: 'agentlane-window-capture',
      nonce: randomUUID(),
      target,
      expires: Date.now() + 120000,
    }),
    { flag: 'wx', mode: 0o600 },
  );
}
export function consumeCapture(path, target) {
  parent(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 1024 ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      stat.nlink !== 1
    )
      throw Error('Invalid capture grant.');
    const record = JSON.parse(readFileSync(fd, 'utf8'));
    if (
      record.kind !== 'agentlane-window-capture' ||
      typeof record.nonce !== 'string' ||
      JSON.stringify(record.target) !== JSON.stringify(target) ||
      !Number.isFinite(record.expires) ||
      record.expires < Date.now()
    )
      throw Error('Capture grant expired or belongs to another window.');
    // Exclusive creation elects exactly one consumer. Preserve the original for operator review.
    writeFileSync(path + '.used', record.nonce, { flag: 'wx', mode: 0o600 });
  } finally {
    closeSync(fd);
  }
}
