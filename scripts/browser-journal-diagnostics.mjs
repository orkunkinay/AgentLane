import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from 'node:fs';
import { join } from 'node:path';
import { brokerJournalVersions } from '../src/broker-store.js';

function inspectHeader(path, expected) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = fstatSync(fd, { bigint: true });
    if (actual.dev !== expected.dev || actual.ino !== expected.ino || !actual.isFile())
      return 'unavailable';
    if (actual.size === 0n) return 'empty';
    // A browser journal retains bounded metadata. Leave a much larger file for manual review.
    if (actual.size > 16n * 1024n * 1024n) return 'unchecked';
    const header = Buffer.alloc(100);
    if (readSync(fd, header, 0, header.length, 0) !== header.length) return 'damaged';
    if (header.toString('ascii', 0, 16) !== 'SQLite format 3\0') return 'damaged';
    // Even a read-only SQLite connection can create shared-memory files for WAL.
    if (header[18] === 2 || header[19] === 2) return 'unchecked';
    if (header[18] !== 1 || header[19] !== 1) return 'unsupported';
  } finally {
    closeSync(fd);
  }
}

function inspectDatabase(DatabaseSync, path, name) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info) return 'uninitialized';
  if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.mode & 0o077n)
    return 'unsafe';
  if (!(info.mode & 0o200n)) return 'read-only';
  accessSync(path, constants.R_OK | constants.W_OK);
  if (
    ['-wal', '-shm', '-journal'].some((suffix) =>
      lstatSync(path + suffix, { throwIfNoEntry: false }),
    )
  )
    return 'unchecked';
  const headerResult = inspectHeader(path, info);
  if (headerResult === 'empty')
    return name === 'broker-lock.sqlite' ? 'empty-lock' : 'uninitialized';
  if (headerResult) return headerResult;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0;');
    if (name === 'operations.sqlite') {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (!brokerJournalVersions.includes(version)) return 'unsupported';
    }
    return db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok' ? 'healthy' : 'damaged';
  } finally {
    db.close();
  }
}

function failure(error) {
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return 'read-only';
  const primary = error.errcode & 0xff;
  if (primary === 5 || primary === 6 || primary === 8) return 'unchecked';
  if (primary === 11 || primary === 26) return 'damaged';
  return 'unavailable';
}

export async function browserJournalDiagnostics(directory) {
  try {
    const state = lstatSync(directory, { throwIfNoEntry: false });
    if (!state) return [{ target: 'state directory', status: 'missing' }];
    if (!state.isDirectory() || state.uid !== process.getuid() || state.mode & 0o077)
      return [{ target: 'state directory', status: 'unsafe' }];
    if ((state.mode & 0o300) !== 0o300) return [{ target: 'state directory', status: 'read-only' }];
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    return [{ target: 'state directory', status: failure(error) }];
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return [{ target: 'SQLite runtime', status: 'unsupported' }];
  }
  return [
    ['broker lock', 'broker-lock.sqlite'],
    ['operations journal', 'operations.sqlite'],
  ].map(([target, name]) => {
    try {
      return { target, status: inspectDatabase(DatabaseSync, join(directory, name), name) };
    } catch (error) {
      return { target, status: failure(error) };
    }
  });
}
