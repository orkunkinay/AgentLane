import { randomUUID } from 'node:crypto';
import { lockContainerLease, verifiedContainer } from './container-lease.js';
export async function createPtyLease(path, pty) {
  const db = lockContainerLease(path, true),
    tag = randomUUID();
  try {
    await pty.open({}, tag);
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
export async function recoverPtyLease(path, pty) {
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
    if (paused) throw Error('Leased PTY container is paused.');
    await pty.recover(id);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
