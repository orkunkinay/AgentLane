import { createHash } from 'node:crypto';
import { ensureWorkspaceJobTables, validateBody } from './workspace.js';
import { CoordinationError } from '../extension/errors.js';

export class WorkspaceJobs {
  constructor(workspace) {
    this.workspace = workspace;
    this.db = workspace.db;
    ensureWorkspaceJobTables(this.db);
  }

  submit(
    id,
    steps,
    priority = 0,
    { admit, transaction = (run) => this.workspace.transaction(run) } = {},
  ) {
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      !Number.isInteger(priority) ||
      Math.abs(priority) > 5 ||
      !Array.isArray(steps) ||
      steps.length < 1 ||
      steps.length > 16
    )
      throw Error('Invalid job.');
    const normalized = steps.map(({ name, version, body, review }) => {
      validateBody(body);
      if (typeof name !== 'string' || !Number.isSafeInteger(version) || version < 1)
        throw Error('Invalid document edit.');
      return review === true ? { name, version, body, review: true } : { name, version, body };
    });
    const payload = JSON.stringify(normalized);
    if (Buffer.byteLength(payload) > 131072) throw Error('Job exceeds payload limit.');
    const digest = createHash('sha256')
      .update(JSON.stringify([priority, payload]))
      .digest('hex');
    return transaction(() => {
      // Admission may have been interrupted while BEGIN waited for the writer.
      admit?.();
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
  control(
    id,
    action,
    value,
    { expected, admit, transaction = (run) => this.workspace.transaction(run) } = {},
  ) {
    return transaction(() => {
      // Admission may have been interrupted while BEGIN waited for the writer.
      admit?.();
      const row = this.get(id);
      if (
        expected &&
        (row.state !== expected.state ||
          row.progress !== expected.progress ||
          row.priority !== expected.priority)
      )
        throw new CoordinationError(
          'JOB_CHANGED',
          'The job changed while the picker was open. Review its current state and try again.',
        );
      if (!['queued', 'running', 'suspended', 'waiting_for_approval'].includes(row.state))
        throw Error('Job is terminal.');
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
  review(id) {
    const row = this.db
      .prepare("SELECT digest,progress,steps FROM job WHERE id=? AND state='waiting_for_approval'")
      .get(id);
    if (!row) throw Error('Job has no pending review.');
    const step = JSON.parse(row.steps)[row.progress];
    const current = this.workspace.read(step.name);
    const receipt = createHash('sha256')
      .update(JSON.stringify([id, row.digest, row.progress, current.version]))
      .digest('hex');
    return {
      id,
      step: row.progress,
      name: step.name,
      current,
      proposed: step.body,
      expectedVersion: step.version,
      receipt,
    };
  }
  decide(id, receipt, approved) {
    return this.workspace.transaction(() => {
      const pending = this.review(id);
      if (pending.receipt !== receipt)
        throw Error('Review is stale. Inspect the current proposal.');
      if (approved && pending.current.version !== pending.expectedVersion)
        throw Error('The staged document changed. Submit a new edit.');
      this.db
        .prepare('INSERT OR REPLACE INTO reviewed_step VALUES(?,?,?)')
        .run(id, pending.step, approved ? 1 : 0);
      if (approved)
        this.db.prepare("UPDATE job SET state='queued',updated=? WHERE id=?").run(Date.now(), id);
      else
        this.db
          .prepare("UPDATE job SET state='cancelled',steps=NULL,updated=? WHERE id=?")
          .run(Date.now(), id);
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
  tick(mayDispatch) {
    return this.workspace.transaction(() => {
      if (this.workspace.isHeld() || (mayDispatch && !mayDispatch())) return false;
      const row = this.db
        .prepare(
          "SELECT * FROM job WHERE state IN ('queued','running') ORDER BY (updated - priority * 30000),updated,rowid LIMIT 1",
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
      } else if (
        (step.review || this.workspace.requiresReview()) &&
        !this.db
          .prepare('SELECT 1 FROM reviewed_step WHERE id=? AND step=? AND approved=1')
          .get(row.id, row.progress)
      ) {
        this.db
          .prepare("UPDATE job SET state='waiting_for_approval',updated=? WHERE id=?")
          .run(Date.now(), row.id);
      } else {
        this.workspace.edit(
          step.name,
          step.version,
          step.body,
          Boolean(step.review || this.workspace.requiresReview()),
        );
        const done = row.progress + 1 === row.total;
        this.db
          .prepare('UPDATE job SET state=?,progress=progress+1,steps=?,updated=? WHERE id=?')
          .run(done ? 'completed' : 'running', done ? null : row.steps, Date.now(), row.id);
      }
      return true;
    });
  }
}
