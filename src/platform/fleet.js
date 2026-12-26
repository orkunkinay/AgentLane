import { privateSQLiteFiles } from './sqlite-files.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export class FleetError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const fail = (code) => {
  throw new FleetError(code);
};
const identifier = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const priorityStepMs = 30000;
// An accidental filter on a queue-wide command must not be silently dropped.
// Copy only own data properties. Inherited flags cannot request private data.
function operatorOptions(input, keys, code) {
  if (
    !input ||
    typeof input !== 'object' ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(input))
  )
    fail(code);
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    const property = Object.getOwnPropertyDescriptor(input, key);
    if (!keys.includes(key) || !property || !Object.hasOwn(property, 'value')) fail(code);
    result[key] = property.value;
  }
  return result;
}
function json(value) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    fail('INVALID_JSON');
  }
  if (!encoded || Buffer.byteLength(encoded) > 65536) fail('PAYLOAD_LIMIT');
  return encoded;
}
export class Fleet {
  static init(dir, tenant, configHash, { maxJobs = 4096, leaseMs = 30000, capacity = 1024 } = {}) {
    if (
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > 1024 ||
      !identifier(tenant) ||
      typeof configHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(configHash) ||
      !Number.isInteger(maxJobs) ||
      maxJobs < 1 ||
      maxJobs > 10000 ||
      !Number.isInteger(leaseMs) ||
      leaseMs < 100 ||
      leaseMs > 300000
    )
      fail('INVALID_CONFIG');
    mkdirSync(dir, { mode: 0o700 });
    const path = join(dir, 'fleet.sqlite');
    closeSync(openSync(path, 'wx', 0o600));
    const db = new DatabaseSync(path);
    try {
      db.exec(`PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
        CREATE TABLE grant_record(tenant TEXT,hash TEXT,max_jobs INTEGER,lease_ms INTEGER,epoch INTEGER,paused INTEGER,revoked INTEGER,capacity INTEGER);
        CREATE TABLE jobs(id TEXT PRIMARY KEY,digest TEXT,payload TEXT,dependencies TEXT,resources TEXT,priority INTEGER,cost INTEGER,timeout INTEGER,created INTEGER,state TEXT,token TEXT,worker TEXT,epoch INTEGER,expires INTEGER,deadline INTEGER,dispatched INTEGER,result TEXT,attempt TEXT,evidence TEXT);
        CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT,state TEXT,time INTEGER);
        CREATE INDEX jobs_state ON jobs(state);`);
      db.prepare('INSERT INTO grant_record VALUES(?,?,?,?,0,0,0,?)').run(
        tenant,
        configHash,
        maxJobs,
        leaseMs,
        capacity,
      );
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    return new Fleet(dir, tenant, configHash);
  }
  constructor(dir, tenant, configHash) {
    const folder = lstatSync(dir);
    const path = join(dir, 'fleet.sqlite');
    if (
      !folder.isDirectory() ||
      folder.uid !== process.getuid() ||
      folder.mode & 0o077 ||
      !privateSQLiteFiles(path)
    )
      fail('PRIVATE_PATH_REQUIRED');
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON');
      const originalGrant = this.grant();
      if (originalGrant.tenant !== tenant || originalGrant.hash !== configHash)
        fail('GRANT_MISMATCH');
      this.tx(() => {
        if (
          !this.db
            .prepare('PRAGMA table_info(grant_record)')
            .all()
            .some((c) => c.name === 'capacity')
        )
          this.db.exec('ALTER TABLE grant_record ADD COLUMN capacity INTEGER NOT NULL DEFAULT 1');
        const columns = this.db.prepare('PRAGMA table_info(jobs)').all();
        if (!columns.some((c) => c.name === 'attempt')) {
          this.db.exec('ALTER TABLE jobs ADD COLUMN attempt TEXT');
          for (const r of this.db.prepare('SELECT id FROM jobs WHERE epoch IS NOT NULL').all())
            this.db.prepare('UPDATE jobs SET attempt=? WHERE id=?').run(randomUUID(), r.id);
        }
        if (!columns.some((c) => c.name === 'terminal_at')) {
          this.db.exec('ALTER TABLE jobs ADD COLUMN terminal_at INTEGER');
          this.db
            .prepare(
              "UPDATE jobs SET terminal_at=? WHERE state IN ('succeeded','failed','cancelled','blocked')",
            )
            .run(Date.now());
        }
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS retention(id INTEGER PRIMARY KEY CHECK(id=1),time INTEGER,disposed INTEGER,audits INTEGER,checkpoint_pending INTEGER)',
        );
        this.db.exec(
          'CREATE INDEX IF NOT EXISTS jobs_schedule ON jobs(state,(created-priority*30000))',
        );
        if (!columns.some((c) => c.name === 'evidence'))
          this.db.exec('ALTER TABLE jobs ADD COLUMN evidence TEXT');
      });
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS monitor_counters(name TEXT PRIMARY KEY,n INTEGER NOT NULL)',
      );
      this.db
        .prepare("INSERT OR IGNORE INTO monitor_counters VALUES('started_at',?)")
        .run(Date.now());
      const grant = this.grant();
      if (grant.tenant !== tenant || grant.hash !== configHash) fail('GRANT_MISMATCH');
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  grant() {
    return this.db.prepare('SELECT * FROM grant_record').get();
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  count(name) {
    const allowed = [
      'queued',
      'running',
      'succeeded',
      'failed',
      'cancelled',
      'blocked',
      'unknown',
      'disposed',
      'dispatched',
      'recovery_before_dispatch',
      'recovery_after_dispatch',
    ];
    if (!allowed.includes(name)) fail('INVALID_EVENT');
    this.db
      .prepare('INSERT INTO monitor_counters VALUES(?,1) ON CONFLICT(name) DO UPDATE SET n=n+1')
      .run(name);
  }
  event(id, state) {
    this.count(state);
    this.db.prepare('INSERT INTO events(id,state,time) VALUES(?,?,?)').run(id, state, Date.now());
    this.db.exec('DELETE FROM events WHERE seq <= (SELECT coalesce(max(seq),0)-32768 FROM events)');
  }
  transition(id, state) {
    this.db
      .prepare('UPDATE jobs SET state=?,token=NULL,expires=NULL,terminal_at=? WHERE id=?')
      .run(
        state,
        ['succeeded', 'failed', 'cancelled', 'blocked'].includes(state) ? Date.now() : null,
        id,
      );
    this.event(id, state);
  }
  recover(now = Date.now()) {
    for (const row of this.db
      .prepare(
        "SELECT id,dispatched,deadline FROM jobs WHERE state='running' AND (expires<=? OR deadline<=?)",
      )
      .all(now, now)) {
      this.count(row.dispatched ? 'recovery_after_dispatch' : 'recovery_before_dispatch');
      this.transition(
        row.id,
        row.dispatched ? 'unknown' : row.deadline <= now ? 'failed' : 'queued',
      );
    }
    for (const row of this.db
      .prepare(
        "SELECT id FROM jobs WHERE state='queued' AND ((deadline IS NOT NULL AND deadline<=?) OR cost>?)",
      )
      .all(now, this.grant().capacity))
      this.transition(row.id, 'failed');
    if (!this.db.prepare("SELECT 1 FROM jobs WHERE state='queued' LIMIT 1").get()) return;
    // Load bounded dependency metadata only. A linear propagation avoids a
    // recursive scan per depth and never introduces a second persisted authority.
    const rows = this.db.prepare('SELECT id,state,dependencies FROM jobs').all();
    const states = new Map(rows.map((row) => [row.id, row.state]));
    const dependents = new Map(),
      blocked = [],
      seen = new Set();
    for (const row of rows) {
      if (row.state !== 'queued') continue;
      for (const dependency of JSON.parse(row.dependencies)) {
        if (!dependents.has(dependency)) dependents.set(dependency, []);
        dependents.get(dependency).push(row.id);
        if (
          !states.has(dependency) ||
          ['failed', 'cancelled', 'unknown', 'blocked'].includes(states.get(dependency))
        ) {
          if (!seen.has(row.id)) {
            seen.add(row.id);
            blocked.push(row.id);
          }
        }
      }
    }
    for (let next = 0; next < blocked.length; next++) {
      const id = blocked[next];
      this.transition(id, 'blocked');
      for (const dependent of dependents.get(id) ?? [])
        if (!seen.has(dependent)) {
          seen.add(dependent);
          blocked.push(dependent);
        }
    }
  }
  submit(input) {
    const {
      id,
      payload,
      dependencies = [],
      resources = [],
      priority = 0,
      timeoutMs = 60000,
      cost = 1,
      deadline,
    } = operatorOptions(
      input,
      ['id', 'payload', 'dependencies', 'resources', 'priority', 'timeoutMs', 'cost', 'deadline'],
      'INVALID_JOB',
    );
    if (
      !identifier(id) ||
      !Array.isArray(dependencies) ||
      dependencies.length > 32 ||
      !Array.isArray(resources) ||
      resources.length > 16 ||
      [...dependencies, ...resources].some((v) => !identifier(v)) ||
      new Set(dependencies).size !== dependencies.length ||
      new Set(resources).size !== resources.length ||
      dependencies.includes(id) ||
      !Number.isInteger(priority) ||
      Math.abs(priority) > 5 ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 100 ||
      timeoutMs > 86400000 ||
      (deadline !== undefined && (!Number.isSafeInteger(deadline) || deadline <= 0)) ||
      !Number.isInteger(cost) ||
      cost < 1 ||
      cost > 1024
    )
      fail('INVALID_JOB');
    const encoded = json(payload);
    // Preserve the digest of existing submissions exactly when no absolute
    // deadline is requested. Changing a deadline is a different job.
    const identity = [encoded, dependencies, resources, priority, timeoutMs, cost];
    if (deadline !== undefined) identity.push(deadline);
    const digest = createHash('sha256').update(json(identity)).digest('hex');
    return this.tx(() => {
      const grant = this.grant();
      if (grant.revoked) fail('REVOKED');
      const prior = this.db.prepare('SELECT digest FROM jobs WHERE id=?').get(id);
      if (prior) {
        if (prior.digest !== digest) fail('ID_CONFLICT');
        return this.status(id);
      }
      if (cost > grant.capacity) fail('INVALID_JOB');
      if (this.db.prepare('SELECT count(*) AS n FROM jobs').get().n >= grant.max_jobs)
        fail('QUEUE_FULL');
      if (dependencies.some((dep) => !this.db.prepare('SELECT id FROM jobs WHERE id=?').get(dep)))
        fail('DEPENDENCY_MISSING');
      const now = Date.now();
      if (deadline !== undefined && deadline <= now) fail('DEADLINE_EXPIRED');
      this.db
        .prepare(
          "INSERT INTO jobs(id,digest,payload,dependencies,resources,priority,cost,timeout,created,deadline,state,dispatched) VALUES(?,?,?,?,?,?,?,?,?,?,'queued',0)",
        )
        .run(
          id,
          digest,
          encoded,
          JSON.stringify(dependencies),
          JSON.stringify(resources),
          priority,
          cost,
          timeoutMs,
          now,
          deadline ?? null,
        );
      this.event(id, 'queued');
      return this.status(id);
    });
  }
  claim({ capacity = 1, workerId } = {}) {
    if (!identifier(workerId) || !Number.isInteger(capacity) || capacity < 1 || capacity > 1024)
      fail('INVALID_CLAIM');
    return this.tx(() => {
      this.recover();
      const grant = this.grant();
      if (grant.paused || grant.revoked) return null;
      const active = this.db
        .prepare("SELECT cost,resources,state FROM jobs WHERE state IN ('running','unknown')")
        .all();
      const total = Math.min(capacity, grant.capacity);
      let available = total;
      for (const job of active) available -= job.cost;
      if (available <= 0) return null;
      // Unknown attempts may never release their reservations. Work that
      // requires one of those resources cannot block independent admission.
      let feasible = total;
      const fixed = new Set(),
        held = new Set();
      for (const job of active) {
        job.resources = JSON.parse(job.resources);
        if (job.state === 'unknown') feasible -= job.cost;
        for (const name of job.resources) {
          held.add(name);
          if (job.state === 'unknown') fixed.add(name);
        }
      }
      const next = this.db.prepare(
        `SELECT j.id,j.timeout,j.deadline,j.cost,j.resources,j.created FROM jobs j
        WHERE j.state='queued' AND j.cost<=?
        AND NOT EXISTS(SELECT 1 FROM json_each(j.resources) r WHERE r.value IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS(SELECT 1 FROM json_each(j.dependencies) d LEFT JOIN jobs dependency ON dependency.id=d.value
          WHERE dependency.id IS NULL OR dependency.state<>'succeeded')
        ORDER BY j.created-j.priority*?,j.rowid LIMIT 1`,
      );
      // Rank before filtering on transient occupancy. Otherwise staggered
      // cost-one jobs can keep a feasible older job out of the ranking forever.
      let row = next.get(feasible, JSON.stringify([...fixed]), priorityStepMs);
      if (!row) return null;
      const needed = new Set(JSON.parse(row.resources));
      if (row.cost > available || [...needed].some((name) => held.has(name))) {
        if (Date.now() - row.created >= priorityStepMs) {
          // After one priority interval, stop assigning its required locks.
          // Conflicting holders must finish before this job can start, so
          // their cost will also be released. Count each holder only once.
          let reserve = row.cost;
          for (const job of active)
            if (job.resources.some((name) => needed.has(name))) reserve -= job.cost;
          available -= Math.max(0, reserve);
          if (available <= 0) return null;
          for (const name of needed) held.add(name);
        }
        row = next.get(available, JSON.stringify([...held]), priorityStepMs);
      }
      if (!row) return null;
      const attempt = randomUUID(),
        token = randomUUID(),
        now = Date.now(),
        deadline = Math.min(row.deadline ?? Infinity, now + row.timeout);
      // The clock may have advanced during a large propagation or query.
      // Never return a lease whose absolute budget has already expired.
      if (deadline <= now) {
        this.recover(now);
        return null;
      }
      this.db
        .prepare(
          "UPDATE jobs SET state='running',token=?,worker=?,epoch=?,expires=?,deadline=?,dispatched=0,attempt=?,evidence=NULL WHERE id=?",
        )
        .run(
          token,
          workerId,
          grant.epoch,
          Math.min(now + grant.lease_ms, deadline),
          deadline,
          attempt,
          row.id,
        );
      this.event(row.id, 'running');
      return {
        id: row.id,
        token,
        attempt,
        epoch: grant.epoch,
        payload: JSON.parse(
          this.db.prepare('SELECT payload FROM jobs WHERE id=?').get(row.id).payload,
        ),
        deadline,
      };
    });
  }
  checked(lease) {
    if (!lease || !identifier(lease.id) || typeof lease.token !== 'string') fail('STALE_LEASE');
    const row = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(lease.id),
      g = this.grant();
    if (
      !row ||
      row.state !== 'running' ||
      row.token !== lease.token ||
      row.attempt !== lease.attempt ||
      row.epoch !== lease.epoch ||
      g.epoch !== lease.epoch ||
      g.paused ||
      g.revoked ||
      row.expires <= Date.now() ||
      row.deadline <= Date.now()
    )
      fail('STALE_LEASE');
    return row;
  }
  heartbeat(lease) {
    return this.tx(() => {
      const r = this.checked(lease);
      this.db
        .prepare('UPDATE jobs SET expires=? WHERE id=?')
        .run(Math.min(Date.now() + this.grant().lease_ms, r.deadline), r.id);
      return this.status(r.id);
    });
  }
  dispatched(lease) {
    return this.tx(() => {
      const current = this.checked(lease);
      if (current.dispatched) fail('STALE_LEASE');
      this.db.prepare('UPDATE jobs SET dispatched=1 WHERE id=?').run(lease.id);
      this.event(lease.id, 'dispatched');
      return this.status(lease.id);
    });
  }
  finish(lease, outcome, result = null) {
    if (!['succeeded', 'failed', 'unknown'].includes(outcome)) fail('INVALID_OUTCOME');
    const encoded = json(result);
    return this.tx(() => {
      this.checked(lease);
      this.db.prepare('UPDATE jobs SET result=? WHERE id=?').run(encoded, lease.id);
      this.transition(lease.id, outcome);
      return this.status(lease.id);
    });
  }
  control(action, options = {}) {
    const review = action === 'reconcile';
    const keys = review
      ? ['id', 'outcome', 'attempt', 'epoch', 'evidenceDigest']
      : action === 'cancel'
        ? ['id']
        : [];
    const code = review ? 'INVALID_RECONCILIATION' : 'INVALID_CONTROL';
    const { id, outcome, attempt, epoch, evidenceDigest } = operatorOptions(options, keys, code);
    if (keys.length && !identifier(id)) fail(code);
    return this.tx(() => {
      this.recover();
      const g = this.grant();
      if (action === 'resume') {
        if (g.revoked) fail('REVOKED');
        this.db.exec('UPDATE grant_record SET paused=0');
      } else if (action === 'pause' || action === 'revoke') {
        this.db
          .prepare('UPDATE grant_record SET paused=1,epoch=epoch+1,revoked=?')
          .run(action === 'revoke' ? 1 : g.revoked);
        for (const r of this.db
          .prepare("SELECT id,dispatched FROM jobs WHERE state='running'")
          .all())
          this.transition(r.id, r.dispatched ? 'unknown' : 'queued');
        if (action === 'revoke')
          for (const r of this.db.prepare("SELECT id FROM jobs WHERE state='queued'").all())
            this.transition(r.id, 'cancelled');
      } else if (action === 'cancel') {
        const r = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
        if (!r) fail('JOB_MISSING');
        if (['queued', 'running', 'blocked'].includes(r.state))
          this.transition(id, r.dispatched ? 'unknown' : 'cancelled');
      } else if (action === 'reconcile') {
        const current = this.status(id);
        if (
          !['succeeded', 'failed'].includes(outcome) ||
          current?.state !== 'unknown' ||
          current.attempt !== attempt ||
          current.epoch !== epoch ||
          typeof evidenceDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(evidenceDigest)
        )
          fail('INVALID_RECONCILIATION');
        this.db.prepare('UPDATE jobs SET evidence=? WHERE id=?').run(evidenceDigest, id);
        this.transition(id, outcome);
      } else fail('INVALID_CONTROL');
      return this.stats();
    });
  }
  status(id, options = {}) {
    const { includePrivate = false } = operatorOptions(
      options,
      ['includePrivate'],
      'INVALID_STATUS',
    );
    if (!identifier(id) || typeof includePrivate !== 'boolean') fail('INVALID_STATUS');
    const row = this.db
      .prepare(
        'SELECT id,state,created,priority,cost,deadline,dispatched,attempt,epoch,evidence,result,payload FROM jobs WHERE id=?',
      )
      .get(id);
    if (!row) return null;
    const { payload, result, ...publicRow } = row;
    return includePrivate
      ? {
          ...publicRow,
          payload: payload === null ? null : JSON.parse(payload),
          result: result === null ? null : JSON.parse(result),
        }
      : publicRow;
  }
  list({ limit = 128, before = Number.MAX_SAFE_INTEGER } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 256 || !Number.isSafeInteger(before))
      fail('INVALID_PAGE');
    return this.db
      .prepare(
        'SELECT rowid AS cursor,id,state,created,priority,cost,deadline FROM jobs WHERE rowid<? ORDER BY rowid DESC LIMIT ?',
      )
      .all(before, limit);
  }
  stats() {
    const g = this.grant();
    return {
      paused: !!g.paused,
      revoked: !!g.revoked,
      epoch: g.epoch,
      oldestQueuedMs: (() => {
        const r = this.db
          .prepare("SELECT min(created) AS oldest FROM jobs WHERE state='queued'")
          .get();
        return r.oldest === null ? 0 : Math.max(0, Date.now() - r.oldest);
      })(),
      activeCost: this.db
        .prepare("SELECT coalesce(sum(cost),0) AS n FROM jobs WHERE state IN ('running','unknown')")
        .get().n,
      states: Object.fromEntries(
        this.db
          .prepare('SELECT state,count(*) AS n FROM jobs GROUP BY state')
          .all()
          .map((r) => [r.state, r.n]),
      ),
    };
  }
  timeline(id) {
    return this.db
      .prepare(
        'SELECT state,time FROM (SELECT seq,state,time FROM events WHERE id=? ORDER BY seq DESC LIMIT 256) ORDER BY seq',
      )
      .all(id);
  }
  dispose(options) {
    const values = operatorOptions(options, ['id', 'before'], 'INVALID_RETENTION');
    if (Object.keys(values).length !== 1) fail('INVALID_RETENTION');
    const { id, before } = values;
    if (id !== undefined && !identifier(id)) fail('INVALID_RETENTION');
    if (id === undefined && (!Number.isSafeInteger(before) || before < 0 || before > Date.now()))
      fail('INVALID_RETENTION');
    return this.tx(() => {
      const rows = id
        ? [this.status(id)].filter(Boolean)
        : this.db.prepare('SELECT id,state FROM jobs WHERE terminal_at<?').all(before);
      let disposed = 0;
      for (const r of rows) {
        if (!['succeeded', 'failed', 'cancelled', 'blocked'].includes(r.state)) continue;
        const change = this.db
          .prepare(
            'UPDATE jobs SET payload=NULL,result=NULL WHERE id=? AND (payload IS NOT NULL OR result IS NOT NULL)',
          )
          .run(r.id);
        if (change.changes) {
          disposed++;
          this.event(r.id, 'disposed');
        }
      }
      return { disposed };
    });
  }
  purge(options) {
    const { before, auditBefore = before } = operatorOptions(
      options,
      ['before', 'auditBefore'],
      'INVALID_RETENTION',
    );
    const now = Date.now();
    if (
      !Number.isSafeInteger(before) ||
      before < 0 ||
      before > now ||
      !Number.isSafeInteger(auditBefore) ||
      auditBefore < 0 ||
      auditBefore > before
    )
      fail('INVALID_RETENTION');
    const result = this.tx(() => {
      const rows = this.db
        .prepare(
          "SELECT id FROM jobs WHERE terminal_at<? AND state IN ('succeeded','failed','cancelled','blocked')",
        )
        .all(before);
      let disposed = 0,
        audits = 0;
      for (const { id } of rows) {
        const disposedChange = this.db
          .prepare(
            'UPDATE jobs SET payload=NULL,result=NULL WHERE id=? AND (payload IS NOT NULL OR result IS NOT NULL)',
          )
          .run(id).changes;
        disposed += disposedChange;
        if (disposedChange) this.count('disposed');
        audits += this.db
          .prepare('DELETE FROM events WHERE id=? AND time<?')
          .run(id, auditBefore).changes;
      }
      this.db
        .prepare('INSERT OR REPLACE INTO retention VALUES(1,?,?,?,1)')
        .run(now, disposed, audits);
      return { disposed, audits };
    });
    // Never unlink SQLite sidecars or force another reader to release a snapshot.
    let pending = true,
      checkpoint;
    this.db.exec('PRAGMA busy_timeout=0');
    try {
      checkpoint = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      pending = !!checkpoint.busy;
    } catch {
      /* Logical purge committed, physical checkpoint must be retried. */
    } finally {
      this.db.exec('PRAGMA busy_timeout=5000');
    }
    // This row contains only aggregate counts. A subsequent WAL frame cannot restore purged data.
    this.db.prepare('UPDATE retention SET checkpoint_pending=? WHERE id=1').run(Number(pending));
    return {
      ...result,
      checkpointPending: pending,
      checkpoint: checkpoint
        ? { busy: checkpoint.busy, frames: checkpoint.log, checkpointed: checkpoint.checkpointed }
        : null,
    };
  }
  monitoring() {
    const values = Object.fromEntries(
      this.db
        .prepare('SELECT name,n FROM monitor_counters')
        .all()
        .map((r) => [r.name, r.n]),
    );
    const events = Object.fromEntries(
      [
        'queued',
        'running',
        'succeeded',
        'failed',
        'cancelled',
        'blocked',
        'unknown',
        'disposed',
        'dispatched',
        'recovery_before_dispatch',
        'recovery_after_dispatch',
      ].map((name) => [name, values[name] || 0]),
    );
    return {
      stats: this.stats(),
      retention: this.retentionStatus(),
      events,
      startedAt: values.started_at,
    };
  }
  retentionStatus() {
    return {
      lastPurge:
        this.db
          .prepare(
            'SELECT time,disposed,audits,checkpoint_pending AS checkpointPending FROM retention WHERE id=1',
          )
          .get() || null,
      privateTerminalJobs: this.db
        .prepare(
          "SELECT count(*) AS n FROM jobs WHERE state IN ('succeeded','failed','cancelled','blocked') AND (payload IS NOT NULL OR result IS NOT NULL)",
        )
        .get().n,
      protectedJobs: this.db
        .prepare("SELECT count(*) AS n FROM jobs WHERE state IN ('running','unknown','queued')")
        .get().n,
      databaseBytes:
        this.db.prepare('PRAGMA page_count').get().page_count *
        this.db.prepare('PRAGMA page_size').get().page_size,
      freePages: this.db.prepare('PRAGMA freelist_count').get().freelist_count,
    };
  }
  cleanup(options) {
    const { before } = operatorOptions(options, ['before'], 'INVALID_RETENTION');
    if (!Number.isSafeInteger(before) || before < 0 || before > Date.now())
      fail('INVALID_RETENTION');
    return this.tx(() => {
      // Preserve deduplication and dependency semantics until explicit retention expiry.
      const rows = this.db
        .prepare(
          "SELECT id FROM jobs WHERE terminal_at<? AND state IN ('succeeded','failed','cancelled','blocked')",
        )
        .all(before);
      let removed = 0;
      for (const r of rows) {
        if (
          this.db
            .prepare('SELECT 1 FROM jobs j,json_each(j.dependencies) d WHERE d.value=?')
            .get(r.id)
        )
          continue;
        this.db.prepare('DELETE FROM events WHERE id=?').run(r.id);
        this.db.prepare('DELETE FROM jobs WHERE id=?').run(r.id);
        removed++;
      }
      return { removed };
    });
  }
  close() {
    this.db.close();
  }
}
