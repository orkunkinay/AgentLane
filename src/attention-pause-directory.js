import {
  linkSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

const tokenName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const optionalStat = { bigint: true, throwIfNoEntry: false };

function ownerOnly(stat) {
  return stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n;
}

export function readPauseDirectory(marker) {
  const stat = lstatSync(marker, optionalStat);
  if (!stat?.isDirectory()) return null;
  if (!ownerOnly(stat)) throw Error('Unsafe attention pause directory.');
  const entries = [];
  for (const name of readdirSync(marker)) {
    if (!tokenName.test(name)) throw Error('Invalid attention pause entry.');
    const entry = lstatSync(join(marker, name), optionalStat);
    if (!entry) continue;
    if (!entry.isFile() || !ownerOnly(entry) || entry.size !== 0n)
      throw Error('Unsafe attention pause entry.');
    entries.push(name);
  }
  if (!sameDirectory(marker, stat))
    throw Object.assign(Error('Pause directory moved.'), { code: 'ENOENT' });
  return { identity: stat, entries: entries.sort() };
}

function sameDirectory(marker, identity) {
  const current = lstatSync(marker, optionalStat);
  return current?.isDirectory() && current.dev === identity.dev && current.ino === identity.ino;
}

function deleteEntry(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
}

// False means the marker changed shape and the caller must inspect it again.
export function publishPauseDirectory(marker, generationPath, previous) {
  const staging = mkdtempSync(join(dirname(marker), '.attention-directory-'));
  const id = randomUUID();
  const token = join(staging, id);
  const seed = join(staging, 'generation');
  let published = false;
  try {
    writeFileSync(token, '', { flag: 'wx', mode: 0o600 });
    // Earlier controllers can only attempt to rename the directory onto a regular file.
    if (!lstatSync(generationPath, optionalStat)) {
      writeFileSync(seed, randomUUID(), { flag: 'wx', mode: 0o600 });
      try {
        linkSync(seed, generationPath);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      unlinkSync(seed);
    }
    const generation = lstatSync(generationPath, { bigint: true });
    if (!generation.isFile() || !ownerOnly(generation))
      throw Error('Unsafe attention pause generation.');
    if (!previous) {
      try {
        renameSync(staging, marker);
        published = true;
        return true;
      } catch (error) {
        if (['ENOTDIR', 'EISDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) return false;
        throw error;
      }
    }
    if (!sameDirectory(marker, previous.identity)) return false;
    try {
      linkSync(token, join(marker, id));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
    for (const name of previous.entries) deleteEntry(join(marker, name));
    return true;
  } finally {
    if (!published) {
      deleteEntry(token);
      deleteEntry(seed);
      rmdirSync(staging);
    }
  }
}

export function retirePauseEntries(marker, selected) {
  if (!sameDirectory(marker, selected.identity)) return false;
  for (const name of selected.entries) deleteEntry(join(marker, name));
  return true;
}

export function removeEmptyPauseDirectory(marker, selected) {
  if (!sameDirectory(marker, selected.identity)) return;
  try {
    rmdirSync(marker);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}
