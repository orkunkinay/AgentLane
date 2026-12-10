import { randomUUID } from 'node:crypto';
import { lockContainerLease, verifiedContainer } from './container-lease.js';
import { removeOwned } from './container-ownership.js';
export async function createPtyLease(path, pty) {
  const generation = pty.attention.pauseGeneration();
  pty.attention.requireAdmissionFence(generation);
  const db = lockContainerLease(path, true),
    tag = randomUUID();
  try {
    await pty.open({}, tag, undefined, generation);
    db.exec('CREATE TABLE pty_grant(id TEXT, tag TEXT, image TEXT, socket TEXT)');
    db.prepare('INSERT INTO pty_grant VALUES(?,?,?,?)').run(
      pty.session.id,
      tag,
      pty.image,
      pty.socketPath,
    );
    db.exec('COMMIT');
    pty.detach();
  } catch (error) {
    await pty.close();
    throw error;
  } finally {
    db.close();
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
