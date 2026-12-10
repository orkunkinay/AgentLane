import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { stateDir } from './paths.js';

export const pauseMarker = 'attention-paused';
export const pauseGenerationFile = 'attention-last-pause';

export function readPauseGeneration(directory = stateDir) {
  let fd;
  try {
    fd = openSync(
      join(directory, pauseGenerationFile),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid()) || stat.mode & 0o077n)
      throw Error('Unsafe attention pause generation.');
    // Resume can also retire an empty marker written by an older controller.
    if (stat.size === 0n) return `legacy:${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
    const token = Buffer.alloc(36);
    if (
      stat.size !== 36n ||
      readSync(fd, token, 0, 36, 0) !== 36 ||
      !/^[0-9a-f-]{36}$/.test(token.toString())
    )
      throw Error('Invalid attention pause generation.');
    return token.toString();
  } finally {
    closeSync(fd);
  }
}

export function attentionControl(action, directory = stateDir) {
  if (!['pause', 'resume', 'status'].includes(action)) throw Error('Use pause, resume or status.');
  if (action === 'pause') mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('State directory must be private.');
  const marker = join(directory, pauseMarker);
  if (action === 'pause') {
    const token = randomUUID();
    const draft = join(directory, '.attention-' + token);
    // Publish a complete marker without replacing a pause that is already active.
    const fd = openSync(draft, 'wx', 0o600);
    try {
      writeFileSync(fd, token);
      linkSync(draft, marker);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      closeSync(fd);
      unlinkSync(draft);
    }
  } else if (action === 'resume') {
    try {
      // Clearing the active pause and publishing its generation are one operation.
      renameSync(marker, join(directory, pauseGenerationFile));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return Boolean(lstatSync(marker, { throwIfNoEntry: false }));
}
