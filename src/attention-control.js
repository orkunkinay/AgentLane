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
import { DatabaseSync } from 'node:sqlite';
import { CoordinationError } from '../extension/errors.js';
import { stateDir } from './paths.js';

export const pauseMarker = 'attention-paused';
export const pauseGenerationFile = 'attention-last-pause';
const emergencyMarker = 'attention-emergency-pause';
const emergencyReceipt = 'attention-last-emergency-pause';
const controlBusy = 'ATTENTION_CONTROL_BUSY';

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

function emergencyPause(directory) {
  const path = join(directory, emergencyMarker);
  const active = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!active) return null;
  const receipt = lstatSync(join(directory, emergencyReceipt), {
    throwIfNoEntry: false,
    bigint: true,
  });
  if (
    !active.isFile() ||
    active.uid !== BigInt(process.getuid()) ||
    active.mode & 0o077n ||
    active.size !== 36n
  )
    throw Error('Unsafe emergency pause.');
  // The receipt pins the acknowledged inode, even after a later Pause replaces the marker.
  if (receipt?.isFile() && active.dev === receipt.dev && active.ino === receipt.ino) return null;
  return readPauseToken(path);
}

export function isAttentionPaused(directory, marker = join(directory, pauseMarker)) {
  return (
    Boolean(lstatSync(marker, { throwIfNoEntry: false })) || emergencyPause(directory) !== null
  );
}

function privateDirectory(directory) {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('State directory must be private.');
  return true;
}

export function readActivePause(directory = stateDir) {
  if (!privateDirectory(directory)) return null;
  return pauseObservation(readPauseToken(join(directory, pauseMarker)), emergencyPause(directory));
}

function pauseObservation(regular, emergency) {
  return emergency === null ? regular : JSON.stringify([regular, emergency]);
}

function pauseChanged() {
  return new CoordinationError(
    'ATTENTION_PAUSE_CHANGED',
    'The background dispatch pause changed. Review its current state and try again.',
  );
}

function withControlLock(directory, timeout, update) {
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
    lock.exec(`PRAGMA busy_timeout=${timeout}; BEGIN IMMEDIATE`);
    return update();
  } catch (error) {
    if ([5, 6].includes(error.errcode & 0xff))
      throw new CoordinationError(
        controlBusy,
        'Background dispatch controls are busy. Try the current decision again.',
        { retrySafe: true },
      );
    throw error;
  } finally {
    lock.close();
  }
}

function draftPath(directory) {
  return join(directory, '.attention-' + randomUUID());
}

function linkIfAbsent(source, target) {
  try {
    linkSync(source, target);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function publishToken(directory, path, mirror) {
  const draft = draftPath(directory);
  const fd = openSync(draft, 'wx', 0o600);
  try {
    writeFileSync(fd, randomUUID());
    // Mirror before publication so a delayed publisher cannot re-pause an acknowledged emergency.
    if (mirror) linkIfAbsent(draft, mirror);
    renameSync(draft, path);
  } catch (error) {
    unlinkSync(draft);
    throw error;
  } finally {
    closeSync(fd);
  }
}

function retireEmergencyPause(directory, observed, generationPath) {
  const draft = draftPath(directory);
  linkSync(join(directory, emergencyMarker), draft);
  let published = false;
  try {
    if (readPauseToken(draft) !== observed) return;
    // Publish the dispatch fence before retiring the exact emergency inode observed.
    publishToken(directory, generationPath);
    renameSync(draft, join(directory, emergencyReceipt));
    published = true;
  } finally {
    if (!published) unlinkSync(draft);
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
  if (action === 'status') return isAttentionPaused(directory, marker);
  if (action === 'pause') {
    try {
      // Reasserting Pause also supersedes confirmations against the old marker.
      withControlLock(directory, 5, () => publishToken(directory, marker));
    } catch (error) {
      if (error.details?.code !== controlBusy) throw error;
      publishToken(directory, join(directory, emergencyMarker), marker);
    }
    return true;
  }
  return withControlLock(directory, 75, () => {
    const regular = readPauseToken(marker);
    const emergency = emergencyPause(directory);
    if (expectedPause !== undefined && pauseObservation(regular, emergency) !== expectedPause)
      throw pauseChanged();
    const generationPath = join(directory, pauseGenerationFile);
    if (regular !== null) {
      try {
        // Clearing the active pause and publishing its generation are one operation.
        renameSync(marker, generationPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (expectedPause !== undefined) throw pauseChanged();
      }
    }
    if (emergency !== null) retireEmergencyPause(directory, emergency, generationPath);
    if (emergencyPause(directory) !== null) linkIfAbsent(join(directory, emergencyMarker), marker);
    return isAttentionPaused(directory, marker);
  });
}
