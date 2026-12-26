import { ensurePrivateSQLiteFiles } from './platform/sqlite-files.js';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CoordinationError } from '../extension/errors.js';

export const brokerJournalVersions = Object.freeze([0, 1, 2, 3, 4]);

export class BrokerAlreadyRunningError extends Error {
  constructor() {
    super('Another AgentLane host is already running for this state directory.');
  }
}

// Kernel-backed SQLite locks are released on process death, including SIGKILL.
// No heartbeat, polling, PID reuse inference or user-space stale-lock deletion.
export async function openBrokerStore(directory) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw Error('AgentLane broker requires Node.js 22.13+ with built-in SQLite.');
  }
  const parent = lstatSync(directory);
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o077)
    throw Error('Unsafe broker database directory');
  const open = (name) => {
    const path = join(directory, name);
    if (!ensurePrivateSQLiteFiles(path)) throw Error('Unsafe broker database permissions');
    const db = new DatabaseSync(path);
    try {
      db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=FULL;');
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
  let lock;
  let lockAcquired = false;
  let db;
  try {
    lock = open('broker-lock.sqlite');
    lock.exec('BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY);');
    lockAcquired = true;
    db = open('operations.sqlite');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (!brokerJournalVersions.includes(version))
      throw Error('Unsupported broker journal schema; preserve it for review.');
    db.exec('BEGIN IMMEDIATE');
    db.exec(`CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY, dedupe TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
      op TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      credential TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, client TEXT NOT NULL, opened INTEGER NOT NULL
    );`);
    if (version < 3)
      db.exec("ALTER TABLE sessions ADD COLUMN environment TEXT NOT NULL DEFAULT ''");
    if (version < 4)
      db.exec(`ALTER TABLE sessions ADD COLUMN verified_open INTEGER NOT NULL DEFAULT 0;
        UPDATE sessions AS s SET verified_open=1 WHERE s.opened=1 AND s.environment<>'' AND EXISTS (
          SELECT 1 FROM operations AS receipt
          WHERE receipt.session=s.session AND receipt.op IN ('open','adopt')
            AND receipt.state='COMPLETED' AND NOT EXISTS (
              SELECT 1 FROM operations AS later
              WHERE later.session=s.session AND later.op IN ('open','adopt','close')
                AND later.rowid>receipt.rowid
                AND later.state NOT IN ('FAILED','CANCELLED')
            )
        );`);
    // Additive index for protected operations. Keep the existing six-column
    // operations layout and let its retention transaction own the lifetime.
    db.exec(`CREATE TABLE IF NOT EXISTS receipt_intents (
      operation TEXT PRIMARY KEY NOT NULL, digest TEXT UNIQUE NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS retire_receipt_intent AFTER DELETE ON operations
      WHEN OLD.op='semanticAction'
      BEGIN
        DELETE FROM receipt_intents WHERE operation=OLD.id;
      END;`);
    // Persist only committed proof. Possible ownership alone grants no reserved admission.
    db.exec(`CREATE TRIGGER IF NOT EXISTS verify_session_open AFTER UPDATE OF state ON operations
      WHEN OLD.state IN ('QUEUED','RUNNING') AND NEW.state='COMPLETED' AND NEW.op IN ('open','adopt')
      BEGIN
        UPDATE sessions SET verified_open=1 WHERE session=NEW.session AND opened=1 AND NOT EXISTS (
          SELECT 1 FROM operations AS later WHERE later.session=NEW.session AND later.op='close'
            AND later.rowid>NEW.rowid AND later.state NOT IN ('FAILED','CANCELLED')
        );
      END;
      PRAGMA user_version=4; COMMIT`);
    db.exec(
      "UPDATE operations SET state=CASE WHEN op IN ('screenshot','structure','semantic','semanticReview','status') THEN 'FAILED' ELSE 'OUTCOME_UNKNOWN' END WHERE state IN ('QUEUED','RUNNING')",
    );
    function transaction(write) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = write();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    }
    // Admission order is independent of wall-clock adjustments. This table
    // already uses rowid order to fence verified opens against later closes.
    const journalSize = db.prepare('SELECT count(*) AS n FROM operations');
    const retireOldest = db.prepare(`
      DELETE FROM operations WHERE rowid IN (
        SELECT rowid FROM operations WHERE state NOT IN ('QUEUED','RUNNING')
        ORDER BY rowid LIMIT ?
      )`);
    const markOpenedStatement = db.prepare('UPDATE sessions SET opened=1 WHERE session=?');
    const clearOpened = db.prepare('UPDATE sessions SET opened=0, verified_open=0 WHERE session=?');
    const clearVerification = db.prepare('UPDATE sessions SET verified_open=0 WHERE session=?');
    function finishReceipt(id, state, sessionToClose) {
      if (!['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'].includes(state))
        throw Error('Invalid journal transition');
      const update = db.prepare(
        "UPDATE operations SET state=? WHERE id=? AND state IN ('QUEUED','RUNNING')",
      );
      if (update.run(state, id).changes && sessionToClose) clearOpened.run(sessionToClose);
    }
    const generation = randomUUID();
    return {
      generation,
      returningSession(credential, environment) {
        return db
          .prepare(
            'SELECT session, client, opened FROM sessions WHERE credential=? AND environment=? AND opened=1 AND verified_open=1',
          )
          .get(credential, environment);
      },
      resolveSession(credential, environment) {
        let row = db
          .prepare('SELECT session, client, opened, environment FROM sessions WHERE credential=?')
          .get(credential);
        if (!row) {
          if (db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count >= 256)
            throw Error('Persistent session capacity exceeded; review local session registry.');
          row = { session: randomUUID(), client: randomUUID(), opened: 0 };
          db.prepare(
            'INSERT INTO sessions (credential,session,client,opened,environment) VALUES (?,?,?,0,?)',
          ).run(credential, row.session, row.client, environment);
        }
        if (row.environment && row.environment !== environment)
          throw Error('Session capability belongs to a different browser environment.');
        if (!row.environment)
          db.prepare('UPDATE sessions SET environment=? WHERE credential=?').run(
            environment,
            credential,
          );
        return row;
      },
      start(session, request, op, markOpened = false, beforeCommit, intent) {
        if (
          intent !== undefined &&
          (op !== 'semanticAction' || typeof intent !== 'string' || !/^[a-f0-9]{64}$/.test(intent))
        )
          throw Error('Invalid receipt reservation');
        const dedupe = createHash('sha256')
          .update(session + '\0' + request)
          .digest('hex');
        return transaction(() => {
          if (db.prepare('SELECT id FROM operations WHERE dedupe=?').get(dedupe))
            throw new CoordinationError(
              'OPERATION_ALREADY_RECORDED',
              'Duplicate operation ID was not replayed; observe the current state.',
            );
          // Check before eviction. A duplicate cannot free its own reservation.
          if (intent && db.prepare('SELECT 1 FROM receipt_intents WHERE digest=?').get(intent))
            throw new CoordinationError(
              'RECEIPT_CONFLICT',
              'Another operation reserved this application receipt. This request was not dispatched.',
              { recovery: 'Check the application receipt. Do not repeat the action.' },
            );
          // Bound retained metadata. Never discard in-flight operations to make room.
          const excess = journalSize.get().n - 4095;
          if (excess > 0 && retireOldest.run(excess).changes !== excess)
            throw new CoordinationError(
              'RESOURCE_BUSY',
              'Browser journal has no settled entries available for retirement.',
              { retrySafe: true },
            );
          const id = randomUUID();
          db.prepare('INSERT INTO operations VALUES (?,?,?,?,?,?)').run(
            id,
            dedupe,
            session,
            op,
            'RUNNING',
            Date.now(),
          );
          if (intent)
            db.prepare('INSERT INTO receipt_intents (operation,digest) VALUES (?,?)').run(
              id,
              intent,
            );
          if (markOpened) markOpenedStatement.run(session);
          beforeCommit?.();
          return id;
        });
      },
      finish(id, state, sessionToClose) {
        if (sessionToClose) transaction(() => finishReceipt(id, state, sessionToClose));
        else finishReceipt(id, state);
      },
      reconcile(receipts, closedSessions, missingWitnesses = []) {
        transaction(() => {
          const unpairedClosures = new Set(closedSessions);
          for (const [id, { state, sessionToClose }] of receipts) {
            finishReceipt(id, state, sessionToClose);
            if (sessionToClose) unpairedClosures.delete(sessionToClose);
          }
          for (const session of unpairedClosures) clearOpened.run(session);
          for (const session of missingWitnesses) clearVerification.run(session);
        });
      },
      list() {
        return db
          .prepare('SELECT id, session, op, state, created FROM operations ORDER BY rowid')
          .all();
      },
      close() {
        db.close();
        lock.close();
      },
    };
  } catch (error) {
    db?.close();
    lock?.close();
    if (!lockAcquired && [5, 6].includes(error?.errcode & 0xff))
      throw new BrokerAlreadyRunningError();
    throw error;
  }
}
