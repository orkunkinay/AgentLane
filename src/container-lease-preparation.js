import { randomUUID } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { lockContainerLease, verifiedContainer } from './container-lease.js';
import { containerId, removeOwned } from './container-ownership.js';

export const ptyLeaseFormat = Object.freeze({
  preparation: 'pty_preparation',
  grant: 'pty_grant',
  label: 'org.agentlane.pty-lease',
  namePrefix: 'agentlane-',
  subject: 'PTY lease',
});
export const displayLeaseFormat = Object.freeze({
  preparation: 'display_preparation',
  grant: 'grant_record',
  label: 'org.agentlane.lease',
  namePrefix: 'agentlane-display-',
  subject: 'Display lease',
});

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

function releaseReservation(path, created) {
  if (!isReservedLease(path, created)) return;
  if (
    ['-journal', '-wal', '-shm'].some((suffix) =>
      lstatSync(path + suffix, { throwIfNoEntry: false }),
    )
  )
    throw Error('Lease still has SQLite transaction files. Preserve them for review.');
  unlinkSync(path);
}

export async function issueContainerLease(
  path,
  { preparation, grant },
  { image, socket, open, close, beforePublish, afterPublish },
) {
  let created, discard, published;
  const db = lockContainerLease(path, true, {
      onCreate: (stat) => {
        created = stat;
      },
      retainLock: true,
    }),
    tag = randomUUID();
  try {
    if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
    db.exec(
      `CREATE TABLE ${preparation} (
        tag TEXT PRIMARY KEY, image TEXT NOT NULL, socket TEXT NOT NULL, id TEXT,
        submitted INTEGER NOT NULL DEFAULT 0, cleanup_count INTEGER NOT NULL DEFAULT 0
      )`,
    );
    db.prepare(`INSERT INTO ${preparation} (tag,image,socket) VALUES (?,?,?)`).run(
      tag,
      image,
      socket,
    );
    db.exec('COMMIT');
    const id = await open({
      lease: tag,
      onSubmitting: () => {
        if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
        db.prepare(`UPDATE ${preparation} SET submitted=1 WHERE tag=?`).run(tag);
      },
      onCreated: (id) => {
        if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
        db.prepare(`UPDATE ${preparation} SET id=? WHERE tag=?`).run(containerId(id), tag);
      },
    });
    beforePublish?.();
    if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
    db.exec(`BEGIN IMMEDIATE; CREATE TABLE ${grant}(id TEXT, tag TEXT, image TEXT, socket TEXT)`);
    db.prepare(`INSERT INTO ${grant} VALUES(?,?,?,?)`).run(containerId(id), tag, image, socket);
    db.exec(`DROP TABLE ${preparation}; COMMIT`);
    published = true;
    afterPublish?.();
  } catch (error) {
    if (!published) {
      await close();
      discard = true;
    }
    throw error;
  } finally {
    db.close();
    // Confirm cleanup before releasing just the private file reserved for this attempt.
    if (discard) releaseReservation(path, created);
  }
}
export function publishedContainerGrant(db, format, { image, socket }) {
  if (hasPreparation(db, format))
    throw Error(
      `${format.subject} was not published. Use the operator destroy command to review cleanup.`,
    );
  const record = db.prepare(`SELECT * FROM ${format.grant}`).get();
  if (
    !record ||
    !/^[a-f0-9]{64}$/.test(record.id) ||
    record.image !== image ||
    record.socket !== socket
  )
    throw Error(`${format.subject} belongs to another environment.`);
  return record;
}

function hasPreparation(db, { preparation }) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(preparation),
  );
}

async function confirmPreparation(
  record,
  { label, namePrefix, subject },
  { engine, image, socket },
) {
  if (
    !record ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.tag) ||
    (record.id !== null && !/^[a-f0-9]{64}$/.test(record.id)) ||
    record.image !== image ||
    record.socket !== socket
  )
    throw Error(`${subject} preparation belongs to another environment.`);
  // Older preparation records have no submission witness and remain unconfirmed.
  if (record.submitted === 0 && record.id === null) return null;
  let stdout;
  try {
    ({ stdout } = await engine.control([
      'inspect',
      '--type',
      'container',
      '--format',
      `{{.Id}} {{.Image}} {{index .Config.Labels "${label}"}} {{index .Config.Labels "org.agentlane.ephemeral"}}`,
      record.id ?? namePrefix + record.tag,
    ]));
  } catch (error) {
    if (!/No such (?:container|object)/i.test(error.stderr ?? '')) throw error;
    if (record.id) return null;
    throw Error(`${subject} container creation is unconfirmed. Preserve the lease for review.`);
  }
  const [id, actualImage, tag, ephemeral] = stdout.trim().split(' ');
  if (
    (record.id && id !== record.id) ||
    actualImage !== record.image ||
    tag !== record.tag ||
    ephemeral !== 'true'
  )
    throw Error(`${subject} preparation container does not match the lease.`);
  return containerId(id);
}

export async function destroyContainerLease(path, format, target) {
  const { preparation, label } = format;
  const created = lstatSync(path, { bigint: true });
  const db = lockContainerLease(path, false, { retainLock: true });
  let release = false;
  try {
    if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
    if (hasPreparation(db, format)) {
      const record = db.prepare(`SELECT * FROM ${preparation}`).get();
      const id = await confirmPreparation(record, format, target);
      if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
      if (id) {
        // Record the immutable ID before deletion so a retried cleanup can confirm absence.
        db.prepare(`UPDATE ${preparation} SET id=? WHERE tag=?`).run(id, record.tag);
        db.exec('COMMIT');
        await removeOwned(target.engine.control, { id });
      } else db.exec('COMMIT');
      if (!isReservedLease(path, created)) throw Error('Lease reservation changed.');
      // A committed write lets SQLite retire any cold transaction file left by the crash.
      db.prepare(`UPDATE ${preparation} SET cleanup_count=cleanup_count+1 WHERE tag=?`).run(
        record.tag,
      );
      release = true;
    } else {
      const { id } = await verifiedContainer(
        target.engine,
        publishedContainerGrant(db, format, target),
        label,
      );
      await removeOwned(target.engine.control, { id });
    }
  } finally {
    db.close();
    if (release) releaseReservation(path, created);
  }
}
