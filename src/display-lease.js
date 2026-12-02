import { lockContainerLease, verifiedContainer } from './container-lease.js';
import { randomUUID } from 'node:crypto';
import { VirtualDisplay } from './virtual-display.js';

export async function issueDisplay(path, engine, image, socket) {
  const db = lockContainerLease(path, true);
  const tag = randomUUID();
  const display = new VirtualDisplay(engine, image);
  try {
    await display.open(tag);
    db.exec('CREATE TABLE grant_record(id TEXT, tag TEXT, image TEXT, socket TEXT)');
    db.prepare('INSERT INTO grant_record VALUES(?,?,?,?)').run(display.name, tag, image, socket);
    db.exec('COMMIT');
  } catch (e) {
    await display.close();
    throw e;
  } finally {
    db.close();
  }
}
export async function attachDisplay(path, display, socket) {
  if (display.name) throw Error('This connection already owns a display.');
  const db = lockContainerLease(path, false);
  try {
    const record = db.prepare('SELECT * FROM grant_record').get();
    if (
      !record ||
      !/^[a-f0-9]{64}$/.test(record.id) ||
      record.image !== display.image ||
      record.socket !== socket
    )
      throw Error('Display lease does not match this configuration.');
    const witnessed = await verifiedContainer(display.engine, record, 'org.agentlane.lease');
    display.name = witnessed.id;
    display.paused = witnessed.paused;
    display.frame = null;
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
