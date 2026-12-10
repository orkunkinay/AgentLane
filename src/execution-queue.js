import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CoordinationError } from '../extension/errors.js';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function database(directory, name, create) {
  const path = join(directory, name);
  if (create) closeSync(openSync(path, 'wx', 0o600));
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Expected a private queue file.');
  return new DatabaseSync(path);
}
function queueKind(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_type'").get())
    return 'terminal';
  return db.prepare('SELECT kind FROM queue_type').get()?.kind;
}
export class ExecutionQueue {
  static openForOperator(directory, options) {
    const { uid, mode } = lstatSync(directory);
    if (uid !== process.getuid() || mode & 0o077 || !lstatSync(directory).isDirectory())
      throw Error('Select a private queue directory.');
    const db = database(directory, 'queue.sqlite', false);
    try {
      const grant = db.prepare('SELECT socket,image FROM grant_record').get();
      return new ExecutionQueue(
        directory,
        grant.socket,
        grant.image,
        false,
        queueKind(db),
        options,
      );
    } finally {
      db.close();
    }
  }
  constructor(
    directory,
    socket,
    image,
    create = false,
    kind = 'terminal',
    { waitForLocks = true } = {},
  ) {
    if (create) mkdirSync(directory, { mode: 0o700 });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Expected a private queue directory.');
    this.directory = directory;
    this.kind = kind;
    this.db = database(directory, 'queue.sqlite', create);
    try {
      this.db.exec(`PRAGMA busy_timeout=${waitForLocks ? 2000 : 0}`);
      if (create) {
        const lock = database(directory, 'worker.sqlite', true);
        lock.close();
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE queue_type(kind TEXT);
          CREATE TABLE grant_record(socket TEXT, image TEXT);
          CREATE TABLE job(id TEXT PRIMARY KEY,digest TEXT,script TEXT,priority INTEGER,state TEXT,run TEXT,created INTEGER,result TEXT);
        `);
        this.db.prepare('INSERT INTO queue_type VALUES(?)').run(kind);
        this.db.prepare('INSERT INTO grant_record VALUES(?,?)').run(socket, image);
        this.db.exec('COMMIT');
      }
      const grant = this.db.prepare('SELECT * FROM grant_record').get();
      if (grant?.socket !== socket || grant.image !== image || queueKind(this.db) !== kind)
        throw Error('Queue belongs to a different execution environment.');
      this.db.exec('CREATE TABLE IF NOT EXISTS checkpoint(id TEXT PRIMARY KEY, progress INTEGER)');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  workerLease() {
    const lock = database(this.directory, 'worker.sqlite', false);
    try {
      lock.exec('BEGIN EXCLUSIVE');
      return lock;
    } catch (error) {
      lock.close();
      throw error;
    }
  }
  submit(id, script, priority = 0) {
    if (
      !uuid.test(id) ||
      typeof script !== 'string' ||
      !script.length ||
      Buffer.byteLength(script) > 8192 ||
      script.includes('\0') ||
      !Number.isInteger(priority) ||
      Math.abs(priority) > 5
    )
      throw Error('Invalid execution job.');
    const digest = createHash('sha256')
      .update(JSON.stringify([script, priority]))
      .digest('hex');
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT digest FROM job WHERE id=?').get(id);
      if (prior && prior.digest !== digest)
        throw Error('Job ID reused with different instructions.');
      if (!prior) {
        if (this.db.prepare('SELECT count(*) AS n FROM job').get().n >= 512)
          throw Error('Execution queue history full. Create a new operator queue.');
        this.db
          .prepare(
            "INSERT INTO job(id,script,digest,priority,created,state) VALUES(?,?,?,?,?,'queued')",
          )
          .run(id, script, digest, priority, Date.now());
      }
      return this.status(id);
    });
  }
  list() {
    return this.db
      .prepare(
        'SELECT id,state,created,priority FROM job ORDER BY created DESC,rowid DESC LIMIT 512',
      )
      .all();
  }
  status(id) {
    const row = this.db
      .prepare('SELECT id,state,priority,created,result FROM job WHERE id=?')
      .get(id);
    if (!row) throw Error('Unknown execution job.');
    const progress = this.db.prepare('SELECT progress FROM checkpoint WHERE id=?').get(id);
    return { ...row, ...progress, result: row.result ? JSON.parse(row.result) : null };
  }
  control(id, op, priority, { expected } = {}) {
    return this.transaction(() => {
      const { state, priority: currentPriority } = this.status(id);
      if (expected && (state !== expected.state || currentPriority !== expected.priority))
        throw new CoordinationError(
          'JOB_CHANGED',
          'The job changed while the picker was open. Review its current state and try again.',
        );
      if (
        op === 'priority' &&
        ['queued', 'suspended'].includes(state) &&
        Number.isInteger(priority) &&
        Math.abs(priority) <= 5
      )
        this.db.prepare('UPDATE job SET priority=? WHERE id=?').run(priority, id);
      else if (op === 'pause' && state === 'queued')
        this.db.prepare("UPDATE job SET state='suspended' WHERE id=?").run(id);
      else if (op === 'resume' && state === 'suspended')
        this.db.prepare("UPDATE job SET state='queued' WHERE id=?").run(id);
      else if (op === 'cancel' && ['queued', 'suspended', 'running', 'cancelling'].includes(state))
        this.db
          .prepare('UPDATE job SET script=NULL,state=? WHERE id=?')
          .run(['running', 'cancelling'].includes(state) ? 'cancelling' : 'cancelled', id);
      else throw Error('Unsupported transition for this job.');
      return this.status(id);
    });
  }
  recover() {
    // Called only while holding the separate kernel-backed worker lock.
    this.db.exec(
      "UPDATE job SET state='outcome_unknown',script=NULL WHERE state IN ('running','cancelling')",
    );
  }
  hasWork() {
    return Boolean(this.db.prepare("SELECT 1 FROM job WHERE state='queued' LIMIT 1").get());
  }
  claim() {
    return this.db
      .prepare(
        `UPDATE job SET state='running',run=? WHERE id=(SELECT id FROM job WHERE state='queued' ORDER BY (created - priority * 30000),created,rowid LIMIT 1) RETURNING id,script,run`,
      )
      .get(randomUUID());
  }
  returnUnstarted(job) {
    this.db
      .prepare(
        `UPDATE job SET state=CASE WHEN state='cancelling' THEN 'cancelled' ELSE 'queued' END,run=NULL
         WHERE id=? AND run=? AND state IN ('running','cancelling')`,
      )
      .run(job.id, job.run);
  }
  checkpoint(job, progress) {
    const result = this.db
      .prepare(
        "INSERT OR REPLACE INTO checkpoint SELECT id,? FROM job WHERE id=? AND run=? AND state='running'",
      )
      .run(progress, job.id, job.run);
    if (!result.changes) throw Error('Job no longer running.');
  }
  finish(job, result, state) {
    this.db
      .prepare(
        "UPDATE job SET state=?,script=NULL,result=? WHERE id=? AND run=? AND state IN ('running','cancelling')",
      )
      .run(state, JSON.stringify(result), job.id, job.run);
  }
  close() {
    this.db.close();
  }
}
