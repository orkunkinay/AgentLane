import { randomUUID } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { lockContainerLease, verifiedContainer } from './container-lease.js';
import { containerId, removeOwned } from './container-ownership.js';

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
    throw Error('PTY lease still has SQLite transaction files. Preserve them for review.');
  unlinkSync(path);
}

export async function createPtyLease(path, pty) {
  const generation = pty.attention.pauseGeneration();
  pty.attention.requireAdmissionFence(generation);
  let created, discard, published;
  const db = lockContainerLease(path, true, {
      onCreate: (stat) => {
        created = stat;
      },
      retainLock: true,
    }),
    tag = randomUUID();
  try {
    if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
    db.exec(
      `CREATE TABLE pty_preparation (
        tag TEXT PRIMARY KEY, image TEXT NOT NULL, socket TEXT NOT NULL, id TEXT,
        submitted INTEGER NOT NULL DEFAULT 0, cleanup_count INTEGER NOT NULL DEFAULT 0
      )`,
    );
    db.prepare('INSERT INTO pty_preparation (tag,image,socket) VALUES (?,?,?)').run(
      tag,
      pty.image,
      pty.socketPath,
    );
    db.exec('COMMIT');
    await pty.open(
      {},
      {
        lease: tag,
        generation,
        onSubmitting: () => {
          if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
          db.prepare('UPDATE pty_preparation SET submitted=1 WHERE tag=?').run(tag);
        },
        onCreated: (id) => {
          if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
          db.prepare('UPDATE pty_preparation SET id=? WHERE tag=?').run(id, tag);
        },
      },
    );
    pty.attention.requireAdmissionFence(generation);
    if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
    db.exec('BEGIN IMMEDIATE; CREATE TABLE pty_grant(id TEXT, tag TEXT, image TEXT, socket TEXT)');
    db.prepare('INSERT INTO pty_grant VALUES(?,?,?,?)').run(
      pty.session.id,
      tag,
      pty.image,
      pty.socketPath,
    );
    db.exec('DROP TABLE pty_preparation; COMMIT');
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
    if (discard) releaseReservation(path, created);
  }
}
function publishedGrant(db, pty) {
  const record = db.prepare('SELECT * FROM pty_grant').get();
  if (
    !record ||
    !/^[a-f0-9]{64}$/.test(record.id) ||
    record.image !== pty.image ||
    record.socket !== pty.socketPath
  )
    throw Error('PTY lease belongs to another environment.');
  return record;
}

async function verifiedLease(path, pty) {
  const db = lockContainerLease(path, false);
  try {
    if (hasPreparation(db))
      throw Error(
        'PTY lease was not published. Use the operator destroy command to review cleanup.',
      );
    const record = publishedGrant(db, pty);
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

function hasPreparation(db) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pty_preparation'").get(),
  );
}

async function confirmPreparation(record, pty) {
  if (
    !record ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.tag) ||
    (record.id !== null && !/^[a-f0-9]{64}$/.test(record.id)) ||
    record.image !== pty.image ||
    record.socket !== pty.socketPath
  )
    throw Error('PTY preparation belongs to another environment.');
  // Older preparation records have no submission witness and remain unconfirmed.
  if (record.submitted === 0 && record.id === null) return null;
  let stdout;
  try {
    ({ stdout } = await pty.engine.control([
      'inspect',
      '--type',
      'container',
      '--format',
      '{{.Id}} {{.Image}} {{index .Config.Labels "org.agentlane.pty-lease"}} {{index .Config.Labels "org.agentlane.ephemeral"}}',
      record.id ?? 'agentlane-' + record.tag,
    ]));
  } catch (error) {
    if (!/No such (?:container|object)/i.test(error.stderr ?? '')) throw error;
    if (record.id) return null;
    throw Error('PTY container creation is unconfirmed. Preserve the lease for review.');
  }
  const [id, image, tag, ephemeral] = stdout.trim().split(' ');
  if (
    (record.id && id !== record.id) ||
    image !== record.image ||
    tag !== record.tag ||
    ephemeral !== 'true'
  )
    throw Error('PTY preparation container does not match the lease.');
  return containerId(id);
}

export async function destroyPtyLease(path, pty) {
  const created = lstatSync(path, { bigint: true });
  const db = lockContainerLease(path, false, { retainLock: true });
  let release = false;
  try {
    if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
    if (hasPreparation(db)) {
      const record = db.prepare('SELECT * FROM pty_preparation').get();
      const id = await confirmPreparation(record, pty);
      if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
      if (id) {
        // Record the immutable ID before deletion so a retried cleanup can confirm absence.
        db.prepare('UPDATE pty_preparation SET id=? WHERE tag=?').run(id, record.tag);
        db.exec('COMMIT');
        await removeOwned(pty.engine.control, { id });
      } else db.exec('COMMIT');
      if (!isReservedLease(path, created)) throw Error('PTY lease reservation changed.');
      // A committed write lets SQLite retire any cold transaction file left by the crash.
      db.prepare('UPDATE pty_preparation SET cleanup_count=cleanup_count+1 WHERE tag=?').run(
        record.tag,
      );
      release = true;
    } else {
      const { id } = await verifiedContainer(
        pty.engine,
        publishedGrant(db, pty),
        'org.agentlane.pty-lease',
      );
      await removeOwned(pty.engine.control, { id });
    }
  } finally {
    db.close();
    if (release) releaseReservation(path, created);
  }
}
