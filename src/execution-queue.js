import { privateSQLiteFiles } from './platform/sqlite-files.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CoordinationError } from '../extension/errors.js';
// Older managed fixtures stored one plain resource name. The SQL expression
// accepts that representation alongside the canonical list.
const reservations = `CASE WHEN json_valid(resource) THEN CASE WHEN json_type(resource)='array' THEN resource
    ELSE json_array(resource) END ELSE json_array(resource) END`;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Only issued for an unstarted or successfully rolled back transaction.
// A raw SQLite error from cleanup must never authorize a second write.
export class QueueWriteBusy extends CoordinationError {
  constructor(error) {
    super('RESOURCE_BUSY', 'The execution queue is busy. No queue change was committed.', {
      retrySafe: true,
      recovery: 'Check current job status before submitting again.',
    });
    this.errcode = error.errcode;
  }
}
function database(directory, name, create) {
  const path = join(directory, name);
  if (create) closeSync(openSync(path, 'wx', 0o600));
  if (!privateSQLiteFiles(path)) throw Error('Expected a private queue file and sidecars.');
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
    this.waitForLocks = waitForLocks;
    this.db = database(directory, 'queue.sqlite', create);
    try {
      this.db.exec(`PRAGMA busy_timeout=${waitForLocks ? 2000 : 0}`);
      this.db.exec('PRAGMA secure_delete=ON');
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
      this.db.exec(`CREATE TABLE IF NOT EXISTS payload_retirement(
        id TEXT PRIMARY KEY, recorded INTEGER NOT NULL, checkpoint_pending INTEGER NOT NULL)`);
      if (kind === 'managed' && create)
        this.db
          .exec(`CREATE TABLE admission(id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL,
          generation INTEGER NOT NULL, sample TEXT, history TEXT);
          INSERT INTO admission VALUES(1,0,0,NULL,NULL);
          ALTER TABLE job ADD COLUMN resource TEXT;
          CREATE INDEX job_state ON job(state);
          CREATE INDEX job_schedule ON job(state, (created - priority * 30000), created);`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  transaction(fn) {
    let started = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      started = true;
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      if (started) this.db.exec('ROLLBACK');
      if (!this.waitForLocks && [5, 6].includes(e?.errcode & 0xff)) throw new QueueWriteBusy(e);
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
    return this.submitBatch([{ id, script, priority }])[0];
  }
  submitBatch(items) {
    if (!Array.isArray(items) || !items.length || items.length > 10000)
      throw Error('Supply 1 to 10,000 jobs.');
    const limit = this.kind === 'managed' ? 10000 : 512;
    return this.transaction(() => {
      let count = this.db.prepare('SELECT count(*) AS n FROM job').get().n;
      const lookup = this.db.prepare('SELECT digest FROM job WHERE id=?');
      const insert = this.db.prepare(
        "INSERT INTO job(id,script,digest,priority,created,state) VALUES(?,?,?,?,?,'queued')",
      );
      return items.map(({ id, script, priority = 0, resources = [] }) => {
        if (
          typeof id !== 'string' ||
          !uuid.test(id) ||
          typeof script !== 'string' ||
          !script.length ||
          Buffer.byteLength(script) > (this.kind === 'managed' ? 16384 : 8192) ||
          script.includes('\0') ||
          !Number.isInteger(priority) ||
          Math.abs(priority) > 5
        )
          throw Error('Invalid execution job.');
        const digest = createHash('sha256')
          .update(JSON.stringify([script, priority]))
          .digest('hex');
        const prior = lookup.get(id);
        if (prior && prior.digest !== digest)
          throw Error('Job ID reused with different instructions.');
        if (!prior) {
          if (count >= limit)
            throw Error('Execution queue history full. Create a new operator queue.');
          insert.run(id, script, digest, priority, Date.now());
          if (this.kind === 'managed' && resources.length)
            this.db
              .prepare('UPDATE job SET resource=? WHERE id=?')
              .run(JSON.stringify(resources), id);
          count++;
        }
        return this.status(id);
      });
    });
  }
  list(before = Number.MAX_SAFE_INTEGER, limit = 512) {
    if (this.kind !== 'managed')
      return this.db
        .prepare(
          'SELECT id,state,created,priority FROM job ORDER BY created DESC,rowid DESC LIMIT 512',
        )
        .all();
    return this.db
      .prepare(
        'SELECT id,state,created,priority,rowid AS cursor FROM job WHERE rowid<? ORDER BY rowid DESC LIMIT ?',
      )
      .all(before, limit);
  }
  admission() {
    const row = this.db.prepare('SELECT * FROM admission WHERE id=1').get();
    return { ...row, sample: JSON.parse(row.sample), history: JSON.parse(row.history) };
  }
  pauseAdmissions(paused) {
    this.db
      .prepare('UPDATE admission SET paused=?,generation=generation+1 WHERE id=1')
      .run(Number(paused));
  }
  recordAdmission(sample, history) {
    this.db
      .prepare('UPDATE admission SET sample=?,history=coalesce(?,history) WHERE id=1')
      .run(JSON.stringify(sample), history ? JSON.stringify(history) : null);
  }
  counts() {
    return Object.fromEntries(
      this.db
        .prepare('SELECT state,count(*) AS count FROM job GROUP BY state')
        .all()
        .map(({ state, count }) => [state, count]),
    );
  }
  activeAttempts() {
    return this.db
      .prepare(
        `SELECT id,run,state,${reservations} AS resources FROM job WHERE state IN ('running','cancelling') ORDER BY rowid`,
      )
      .all()
      .map((row) => ({ ...row, resources: JSON.parse(row.resources).filter(Boolean) }));
  }
  status(id) {
    const columns = ['managed', 'browser'].includes(this.kind)
      ? 'id,state,priority,created,result,run'
      : 'id,state,priority,created,result';
    const row = this.db.prepare(`SELECT ${columns} FROM job WHERE id=?`).get(id);
    if (!row) throw Error('Unknown execution job.');
    const progress = this.db.prepare('SELECT progress FROM checkpoint WHERE id=?').get(id);
    const reconciliation =
      this.kind === 'browser' &&
      this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reconciliation'")
        .get()
        ? this.db
            .prepare(
              'SELECT run,evidence AS evidenceSha256,resolution,recorded FROM reconciliation WHERE id=?',
            )
            .get(id)
        : undefined;
    return {
      ...row,
      ...progress,
      result: row.result ? JSON.parse(row.result) : null,
      ...(reconciliation ? { reconciliation } : {}),
    };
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
  reconcileBrowser(id, run, evidenceSha256, resolution) {
    if (
      this.kind !== 'browser' ||
      !uuid.test(id) ||
      !uuid.test(run) ||
      !/^[0-9a-f]{64}$/.test(evidenceSha256) ||
      !['completed', 'failed', 'cancelled'].includes(resolution)
    )
      throw Error('Invalid browser reconciliation.');
    return this.transaction(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS reconciliation(
        id TEXT PRIMARY KEY, run TEXT NOT NULL, evidence TEXT NOT NULL,
        resolution TEXT NOT NULL, recorded INTEGER NOT NULL)`);
      const changed = this.db
        .prepare("UPDATE job SET state=? WHERE id=? AND run=? AND state='outcome_unknown'")
        .run(resolution, id, run);
      if (!changed.changes) throw Error('Reconciliation requires the exact unknown attempt.');
      this.db
        .prepare('INSERT INTO reconciliation VALUES(?,?,?,?,?)')
        .run(id, run, evidenceSha256, resolution, Date.now());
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
  claim(blocked = []) {
    const managed = this.kind === 'managed';
    const gate = managed
      ? `AND (SELECT paused FROM admission WHERE id=1)=0
      AND NOT EXISTS(SELECT 1 FROM json_each(${reservations})
        WHERE value IN (SELECT value FROM json_each(?)))`
      : '';
    const args = managed ? [randomUUID(), JSON.stringify(blocked)] : [randomUUID()];
    return this.db
      .prepare(
        `UPDATE job SET state='running',run=? WHERE id=(SELECT id FROM job WHERE state='queued' ${gate} ORDER BY (created - priority * 30000),created,rowid LIMIT 1) RETURNING id,script,run`,
      )
      .get(...args);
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
  retirePayload(id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw Error('Invalid retirement job.');
    const recorded = this.transaction(() => {
      const job = this.status(id);
      if (!['completed', 'failed', 'cancelled'].includes(job.state))
        throw Error('Retirement requires a resolved terminal job.');
      this.db.prepare('UPDATE job SET script=NULL,result=NULL WHERE id=?').run(id);
      this.db
        .prepare(
          `INSERT INTO payload_retirement VALUES(?,?,1)
        ON CONFLICT(id) DO UPDATE SET checkpoint_pending=1`,
        )
        .run(id, Date.now());
      return this.db.prepare('SELECT recorded FROM payload_retirement WHERE id=?').get(id).recorded;
    });
    let checkpointPending = true;
    this.db.exec('PRAGMA busy_timeout=0');
    try {
      checkpointPending = !!this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy;
    } catch {
      // Logical retirement committed. Retry after readers or maintenance release locks.
    } finally {
      this.db.exec(`PRAGMA busy_timeout=${this.waitForLocks ? 2000 : 0}`);
    }
    this.db
      .prepare('UPDATE payload_retirement SET checkpoint_pending=? WHERE id=?')
      .run(Number(checkpointPending), id);
    return { id, recorded, retired: true, checkpointPending };
  }
  close() {
    this.db.close();
  }
}
