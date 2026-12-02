import { createHash } from 'node:crypto';
import { validateBody } from './workspace.js';

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class WorkspaceJobs {
  constructor(workspace) {
    this.workspace = workspace;
    this.db = workspace.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS job (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, steps TEXT, total INTEGER NOT NULL,
      progress INTEGER DEFAULT 0, priority INTEGER NOT NULL, state TEXT NOT NULL,
      submitted INTEGER NOT NULL, updated INTEGER NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS worker_sample(
      id INTEGER PRIMARY KEY CHECK(id=1), seen INTEGER NOT NULL, rss INTEGER NOT NULL,
      admission TEXT NOT NULL
    )`);
  }

  submit(id, steps, priority = 0) {
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      !Number.isInteger(priority) ||
      Math.abs(priority) > 5 ||
      !Array.isArray(steps) ||
      steps.length < 1 ||
      steps.length > 16
    )
      throw Error('Invalid job.');
    const normalized = steps.map(({ name, version, body }) => {
      validateBody(body);
      if (typeof name !== 'string' || !Number.isSafeInteger(version) || version < 1)
        throw Error('Invalid document edit.');
      return { name, version, body };
    });
    const payload = JSON.stringify(normalized);
    if (Buffer.byteLength(payload) > 131072) throw Error('Job exceeds payload limit.');
    const digest = createHash('sha256')
      .update(JSON.stringify([priority, payload]))
      .digest('hex');
    return transaction(this.db, () => {
      const existing = this.db.prepare('SELECT digest FROM job WHERE id=?').get(id);
      if (existing) {
        if (existing.digest !== digest)
          throw Error('Request ID already used for different instructions.');
        return this.get(id);
      }
      this.workspace.requireAgentControl();
      if (this.db.prepare('SELECT count(*) AS n FROM job').get().n >= 512)
        throw Error('Workspace job history is full.');
      for (const step of normalized) this.workspace.read(step.name);
      const now = Date.now();
      this.db
        .prepare(
          "INSERT INTO job(id,digest,steps,total,priority,state,submitted,updated) VALUES(?,?,?,?,?,'queued',?,?)",
        )
        .run(id, digest, payload, steps.length, priority, now, now);
      return this.get(id);
    });
  }
  get(id) {
    const row = this.db
      .prepare(
        'SELECT id,total,progress,priority,state,submitted,updated,error FROM job WHERE id=?',
      )
      .get(id);
    if (!row) throw Error('Unknown job.');
    return row;
  }
  list() {
    return this.db
      .prepare(
        'SELECT id,total,progress,priority,state,submitted,updated,error FROM job ORDER BY submitted DESC,rowid DESC',
      )
      .all();
  }
  control(id, action, value) {
    return transaction(this.db, () => {
      const row = this.get(id);
      if (!['queued', 'running', 'suspended'].includes(row.state)) throw Error('Job is terminal.');
      if (action === 'priority' && Number.isInteger(value) && Math.abs(value) <= 5)
        this.db
          .prepare('UPDATE job SET priority=?,updated=? WHERE id=?')
          .run(value, Date.now(), id);
      else {
        const state = { pause: 'suspended', resume: 'queued', cancel: 'cancelled' }[action];
        if (!state || (action === 'resume' && row.state !== 'suspended'))
          throw Error('Invalid job transition.');
        this.db
          .prepare(
            "UPDATE job SET state=?,updated=?,steps=CASE WHEN ?='cancelled' THEN NULL ELSE steps END WHERE id=?",
          )
          .run(state, Date.now(), state, id);
      }
      return this.get(id);
    });
  }
  sample(admission) {
    this.db
      .prepare('INSERT OR REPLACE INTO worker_sample VALUES(1,?,?,?)')
      .run(Date.now(), process.memoryUsage.rss(), admission);
  }
  workerStatus() {
    const sample = this.db.prepare('SELECT seen,rss,admission FROM worker_sample WHERE id=1').get();
    if (!sample) return { state: 'unobserved' };
    return { ...sample, state: Date.now() - sample.seen < 10000 ? 'recent' : 'stale' };
  }
  hasWork() {
    return (
      !this.workspace.isHeld() &&
      Boolean(
        this.db.prepare("SELECT 1 FROM job WHERE state IN ('queued','running') LIMIT 1").get(),
      )
    );
  }
  tick() {
    return transaction(this.db, () => {
      if (this.workspace.isHeld()) return false;
      const row = this.db
        .prepare(
          "SELECT * FROM job WHERE state IN ('queued','running') ORDER BY priority DESC,updated,rowid LIMIT 1",
        )
        .get();
      if (!row) return false;
      const step = JSON.parse(row.steps)[row.progress];
      const current = this.workspace.read(step.name);
      if (current.version !== step.version) {
        this.db
          .prepare(
            "UPDATE job SET state='failed',error='Document version conflict',steps=NULL,updated=? WHERE id=?",
          )
          .run(Date.now(), row.id);
      } else {
        this.workspace.edit(step.name, step.version, step.body);
        const done = row.progress + 1 === row.total;
        this.db
          .prepare('UPDATE job SET state=?,progress=progress+1,steps=?,updated=? WHERE id=?')
          .run(done ? 'completed' : 'running', done ? null : row.steps, Date.now(), row.id);
      }
      return true;
    });
  }
}
