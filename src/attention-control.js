import {
  closeSync,
  constants,
  fstatSync,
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
import { DatabaseSync } from 'node:sqlite';
import { CoordinationError } from '../extension/errors.js';
import { stateDir } from './paths.js';

export const pauseMarker = 'attention-paused';
export const pauseGenerationFile = 'attention-last-pause';

function readPauseToken(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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

export function readPauseGeneration(directory = stateDir) {
  return readPauseToken(join(directory, pauseGenerationFile));
}

function privateDirectory(directory) {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('State directory must be private.');
  return true;
}

export function readActivePause(directory = stateDir) {
  return privateDirectory(directory) ? readPauseToken(join(directory, pauseMarker)) : null;
}

function pauseChanged() {
  return new CoordinationError(
    'ATTENTION_PAUSE_CHANGED',
    'The background dispatch pause changed. Review its current state and try again.',
  );
}

function withControlLock(directory, update) {
  const path = join(directory, 'attention-control.sqlite');
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid() || file.mode & 0o077 || file.nlink !== 1)
    throw Error('Unsafe attention control lock.');
  const lock = new DatabaseSync(path);
  try {
    lock.exec('PRAGMA busy_timeout=75; BEGIN IMMEDIATE');
    return update();
  } catch (error) {
    if ([5, 6].includes(error.errcode & 0xff))
      throw new CoordinationError(
        'ATTENTION_CONTROL_BUSY',
        'Background dispatch controls are busy. Try the current decision again.',
        { retrySafe: true },
      );
    throw error;
  } finally {
    lock.close();
  }
}

export function attentionControl(action, directory = stateDir, { expectedPause } = {}) {
  if (!['pause', 'resume', 'status'].includes(action)) throw Error('Use pause, resume or status.');
  if (action === 'pause') mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!privateDirectory(directory)) {
    if (expectedPause !== undefined) throw pauseChanged();
    return false;
  }
  const marker = join(directory, pauseMarker);
  if (action === 'status') return Boolean(lstatSync(marker, { throwIfNoEntry: false }));
  return withControlLock(directory, () => {
    if (action === 'pause') {
      const token = randomUUID();
      const draft = join(directory, '.attention-' + token);
      const fd = openSync(draft, 'wx', 0o600);
      try {
        writeFileSync(fd, token);
        // Reasserting Pause supersedes open confirmations, without clearing the active marker.
        renameSync(draft, marker);
      } catch (error) {
        unlinkSync(draft);
        throw error;
      } finally {
        closeSync(fd);
      }
    } else {
      if (expectedPause !== undefined && readPauseToken(marker) !== expectedPause)
        throw pauseChanged();
      try {
        // Clearing the active pause and publishing its generation are one operation.
        renameSync(marker, join(directory, pauseGenerationFile));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (expectedPause !== undefined) throw pauseChanged();
      }
    }
    return Boolean(lstatSync(marker, { throwIfNoEntry: false }));
  });
}
