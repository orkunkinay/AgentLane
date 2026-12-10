import { randomUUID } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { lockContainerLease, verifiedContainer } from './container-lease.js';
import { removeOwned } from './container-ownership.js';

function isReservedLease(path, created) {
  const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return (
    current?.dev === created.dev &&
    current.ino === created.ino &&
    current.isFile() &&
    current.nlink === 1n &&
    current.uid === created.uid &&
    (current.mode & 0o077n) === 0n
  );
}

export async function createPtyLease(path, pty) {
  const generation = pty.attention.pauseGeneration();
  pty.attention.requireAdmissionFence(generation);
  let created, discard, published;
  const db = lockContainerLease(path, true, (stat) => {
      created = stat;
    }),
    tag = randomUUID();
  try {
    await pty.open({}, tag, undefined, generation);
    pty.attention.requireAdmissionFence(generation);
    if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
    db.exec('CREATE TABLE pty_grant(id TEXT, tag TEXT, image TEXT, socket TEXT)');
    db.prepare('INSERT INTO pty_grant VALUES(?,?,?,?)').run(
      pty.session.id,
      tag,
      pty.image,
      pty.socketPath,
    );
    db.exec('COMMIT');
    published = true;
    pty.detach();
  } catch (error) {
    if (!published) {
      await pty.close();
      discard = true;
    }
    throw error;
  } finally {
    db.close();
    // Confirm cleanup before releasing just the private file reserved for this attempt.
    if (discard && isReservedLease(path, created)) unlinkSync(path);
  }
}
async function verifiedLease(path, pty) {
  const db = lockContainerLease(path, false);
  try {
    const record = db.prepare('SELECT * FROM pty_grant').get();
    if (
      !record ||
      !/^[a-f0-9]{64}$/.test(record.id) ||
      record.image !== pty.image ||
      record.socket !== pty.socketPath
    )
      throw Error('PTY lease belongs to another environment.');
    const { id, paused } = await verifiedContainer(pty.engine, record, 'org.agentlane.pty-lease');
    return { db, id, paused };
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function recoverPtyLease(path, pty, generation = pty.attention.pauseGeneration()) {
  pty.attention.requireAdmissionFence(generation);
  const { db, id, paused } = await verifiedLease(path, pty);
  try {
    if (paused) throw Error('Leased PTY container is paused.');
    await pty.recover(id, generation);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function destroyPtyLease(path, pty) {
  const { db, id } = await verifiedLease(path, pty);
  try {
    await removeOwned(pty.engine.control, { id });
  } finally {
    db.close();
  }
}
