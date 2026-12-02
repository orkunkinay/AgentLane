import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { VirtualDisplay } from './virtual-display.js';

function lock(path, create) {
  const parent = lstatSync(dirname(path));
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o077)
    throw Error('Use a private operator-owned directory for the display lease.');
  if (create) closeSync(openSync(path, 'wx', 0o600));
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.nlink !== 1)
    throw Error('Expected a private operator-owned display lease.');
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
export async function issueDisplay(path, engine, image, socket) {
  const db = lock(path, true);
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
  const db = lock(path, false);
  try {
    const record = db.prepare('SELECT * FROM grant_record').get();
    if (
      !record ||
      !/^[a-f0-9]{64}$/.test(record.id) ||
      record.image !== display.image ||
      record.socket !== socket
    )
      throw Error('Display lease does not match this configuration.');
    const { stdout } = await display.engine.control([
      'inspect',
      '--type',
      'container',
      '--format',
      '{{.Id}} {{.Image}} {{index .Config.Labels "org.agentlane.lease"}} {{.State.Running}} {{.State.Paused}}',
      record.id,
    ]);
    const [id, image, tag, running, paused] = stdout.trim().split(' ');
    if (id !== record.id || image !== record.image || tag !== record.tag || running !== 'true')
      throw Error('Original display unavailable.');
    display.name = id;
    display.paused = paused === 'true';
    display.frame = null;
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
