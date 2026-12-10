import { DatabaseSync } from 'node:sqlite';
import { closeSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
export function lockContainerLease(path, create, { onCreate, retainLock = false } = {}) {
  const parent = lstatSync(dirname(path));
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o077)
    throw Error('Use a private operator-owned directory for the container lease.');
  if (create) {
    const fd = openSync(path, 'wx', 0o600);
    try {
      if (onCreate) onCreate(fstatSync(fd, { bigint: true }));
    } finally {
      closeSync(fd);
    }
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.nlink !== 1)
    throw Error('Expected a private operator-owned container lease.');
  const db = new DatabaseSync(path);
  try {
    if (retainLock) db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL');
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function verifiedContainer(engine, record, label) {
  const { stdout } = await engine.control([
    'inspect',
    '--type',
    'container',
    '--format',
    '{{.Id}} {{.Image}} {{index .Config.Labels "' +
      label +
      '"}} {{.State.Running}} {{.State.Paused}}',
    record.id,
  ]);
  const [id, image, tag, running, paused] = stdout.trim().split(' ');
  if (id !== record.id || image !== record.image || tag !== record.tag || running !== 'true')
    throw Error('Original leased container unavailable.');
  return { id, paused: paused === 'true' };
}
