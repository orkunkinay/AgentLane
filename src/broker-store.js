import { lstatSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CoordinationError } from '../extension/errors.js';

export const brokerJournalVersions = Object.freeze([0, 1, 2, 3]);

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
  const open = (name) => {
    const path = join(directory, name);
    try {
      const info = lstatSync(path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.uid !== process.getuid() ||
        info.mode & 0o077
      )
        throw Error('Unsafe broker database permissions');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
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
    db.exec('PRAGMA user_version=3; COMMIT');
    db.exec(
      "UPDATE operations SET state=CASE WHEN op IN ('screenshot','structure','status') THEN 'FAILED' ELSE 'OUTCOME_UNKNOWN' END WHERE state IN ('QUEUED','RUNNING')",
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
    const setOpened = (session, opened) =>
      db.prepare('UPDATE sessions SET opened=? WHERE session=?').run(opened ? 1 : 0, session);
    function finishReceipt(id, state, sessionToClose) {
      if (!['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN'].includes(state))
        throw Error('Invalid journal transition');
      const update = db.prepare(
        "UPDATE operations SET state=? WHERE id=? AND state IN ('QUEUED','RUNNING')",
      );
      if (update.run(state, id).changes && sessionToClose) setOpened(sessionToClose, false);
    }
    const generation = randomUUID();
    return {
      generation,
      returningSession(credential, environment) {
        return db
          .prepare(
            `SELECT s.session, s.client, s.opened FROM sessions AS s
             WHERE s.credential=? AND s.environment=? AND s.opened=1 AND EXISTS (
               SELECT 1 FROM operations AS receipt
               WHERE receipt.session=s.session AND receipt.op IN ('open','adopt')
                 AND receipt.state='COMPLETED' AND receipt.rowid > COALESCE((
                   SELECT max(rowid) FROM operations
                   WHERE session=s.session AND op='close' AND state='COMPLETED'
                 ), 0)
             )`,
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
          db.prepare('INSERT INTO sessions VALUES (?,?,?,0,?)').run(
            credential,
            row.session,
            row.client,
            environment,
          );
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
      start(session, request, op, markOpened = false, beforeCommit) {
        const dedupe = createHash('sha256')
          .update(session + '\0' + request)
          .digest('hex');
        return transaction(() => {
          if (db.prepare('SELECT id FROM operations WHERE dedupe=?').get(dedupe))
            throw new CoordinationError(
              'OPERATION_ALREADY_RECORDED',
              'Duplicate operation ID was not replayed; observe the current state.',
            );
          // Bound retained metadata. Never discard in-flight operations to make room.
          const active = db
            .prepare("SELECT COUNT(*) AS count FROM operations WHERE state IN ('QUEUED','RUNNING')")
            .get().count;
          db.prepare(
            "DELETE FROM operations WHERE id IN (SELECT id FROM operations WHERE state NOT IN ('QUEUED','RUNNING') ORDER BY created DESC LIMIT -1 OFFSET ?)",
          ).run(Math.max(0, 4095 - active));
          const id = randomUUID();
          db.prepare('INSERT INTO operations VALUES (?,?,?,?,?,?)').run(
            id,
            dedupe,
            session,
            op,
            'RUNNING',
            Date.now(),
          );
          if (markOpened) setOpened(session, true);
          beforeCommit?.();
          return id;
        });
      },
      finish(id, state, sessionToClose) {
        if (sessionToClose) transaction(() => finishReceipt(id, state, sessionToClose));
        else finishReceipt(id, state);
      },
      reconcile(receipts, closedSessions) {
        transaction(() => {
          const unpairedClosures = new Set(closedSessions);
          for (const [id, { state, sessionToClose }] of receipts) {
            finishReceipt(id, state, sessionToClose);
            if (sessionToClose) unpairedClosures.delete(sessionToClose);
          }
          for (const session of unpairedClosures) setOpened(session, false);
        });
      },
      list() {
        return db
          .prepare('SELECT id, session, op, state, created FROM operations ORDER BY created')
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
