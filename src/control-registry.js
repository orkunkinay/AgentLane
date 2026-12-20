import { DatabaseSync } from 'node:sqlite';
import {
  constants,
  mkdirSync,
  lstatSync,
  openSync,
  closeSync,
  fstatSync,
  watch,
  writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CoordinationError } from '../extension/errors.js';
const busyTimeoutMs = 1500;
const sqliteBusy = (error) => [5, 6].includes(error.errcode & 0xff);
export function runtimeCapacityRefusal() {
  return new CoordinationError('RUNTIME_CAPACITY', 'Runtime in-flight limit reached.', {
    retrySafe: true,
    recovery: 'Wait for an outstanding request to finish before retrying.',
  });
}

export class ControlRegistry {
  constructor(directory, create = false, { waitForLocks = true } = {}) {
    if (create) mkdirSync(directory, { mode: 0o700 });
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o077)
      throw Error('Select a private control directory owned by this user.');
    const path = join(directory, 'control.sqlite');
    this.cancelPath = join(directory, 'cancel-wakeup');
    if (create) closeSync(openSync(path, 'wx', 0o600));
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || file.mode & 0o077)
      throw Error('Unsafe control registry.');
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
      const initialize = () => {
        if (create)
          this.db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE agent(id TEXT PRIMARY KEY,adapters TEXT,seen INTEGER,rss INTEGER,control TEXT);
   CREATE TABLE action(id INTEGER PRIMARY KEY,agent TEXT,adapter TEXT,intent TEXT,started INTEGER,elapsed INTEGER,outcome TEXT);
   COMMIT`);
        this.db.exec(`CREATE TABLE IF NOT EXISTS handoff(
      agent TEXT, adapter TEXT, request TEXT, reason TEXT, state TEXT, updated INTEGER,
      PRIMARY KEY(agent,request));
      CREATE UNIQUE INDEX IF NOT EXISTS active_handoff ON handoff(agent,adapter)
      WHERE state IN ('waiting','human_control');`);
        this.#ensureControlVersions();
      };
      if (waitForLocks) initialize();
      else this.#withoutWaiting(initialize);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  #ensureControlVersions() {
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='track_agent_control_update'",
        )
        .get()
    )
      return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Keep the original agent column layout usable by older runtimes and CLI writers.
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS agent_control_version(agent TEXT PRIMARY KEY, version TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS track_agent_control_insert AFTER INSERT ON agent BEGIN
          INSERT INTO agent_control_version VALUES(NEW.id, hex(randomblob(16)));
        END;
        CREATE TRIGGER IF NOT EXISTS track_agent_control_delete AFTER DELETE ON agent BEGIN
          DELETE FROM agent_control_version WHERE agent=OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS track_agent_control_update AFTER UPDATE OF control ON agent BEGIN
          INSERT INTO agent_control_version VALUES(NEW.id, hex(randomblob(16)))
          ON CONFLICT(agent) DO UPDATE SET version=excluded.version;
        END;
        COMMIT
      `);
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
  start(adapters, id = randomUUID(), { wait = true } = {}) {
    if (wait) return this.#register(adapters, id);
    return this.#withoutWaiting(() => this.#register(adapters, id));
  }
  #register(adapters, id) {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Expiring an old heartbeat fences a returning process. No uncertain operation is replayed.
      this.db
        .prepare(
          "UPDATE action SET outcome='unknown' WHERE outcome='running' AND agent IN (SELECT id FROM agent WHERE seen<?)",
        )
        .run(now - 60000);
      this.db
        .prepare('DELETE FROM handoff WHERE agent IN (SELECT id FROM agent WHERE seen<?)')
        .run(now - 60000);
      this.db.prepare('DELETE FROM agent WHERE seen<?').run(now - 60000);
      if (this.db.prepare('SELECT count(*) AS n FROM agent').get().n >= 128)
        throw Error('Runtime connection limit.');
      this.db
        .prepare("INSERT INTO agent(id,adapters,seen,rss,control) VALUES(?,?,?,?,'enabled')")
        .run(id, adapters.join(', '), now, process.memoryUsage.rss());
      this.db.exec('COMMIT');
      return id;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  heartbeat(id) {
    return this.#withoutWaiting(() => {
      try {
        return this.db
          .prepare('UPDATE agent SET seen=?,rss=? WHERE id=? RETURNING control')
          .get(Date.now(), process.memoryUsage.rss(), id)?.control;
      } catch (error) {
        if (!sqliteBusy(error)) throw error;
        // A reserved writer can prevent the sample update while cancellation remains readable.
        return this.controlState(id);
      }
    });
  }
  controlState(id, { wait = true } = {}) {
    const read = () => this.db.prepare('SELECT control FROM agent WHERE id=?').get(id)?.control;
    return wait ? read() : this.#withoutWaiting(read);
  }
  controlObservation(id, { wait = true } = {}) {
    const read = () =>
      this.db
        .prepare(
          'SELECT control, version FROM agent LEFT JOIN agent_control_version ON agent.id=agent_control_version.agent WHERE agent.id=?',
        )
        .get(id);
    return wait ? read() : this.#withoutWaiting(read);
  }
  lockActiveConnection(id, { wait = true } = {}) {
    if (wait) this.db.exec('BEGIN IMMEDIATE');
    else
      this.#withoutWaiting(
        () => this.db.exec('BEGIN IMMEDIATE'),
        'Read the current document before retrying the staged edit.',
      );
    const unlock = () => this.db.exec('ROLLBACK');
    try {
      const state = this.controlState(id);
      if (state !== 'enabled' && state !== 'paused')
        throw new CoordinationError(
          state === 'cancelled' ? 'RUNTIME_CANCELLED' : 'RUNTIME_CONNECTION_ENDED',
          'The runtime connection is no longer active.',
        );
      return unlock;
    } catch (error) {
      unlock();
      throw error;
    }
  }
  list() {
    return this.db
      .prepare('SELECT id,adapters,seen,rss,control FROM agent ORDER BY seen DESC')
      .all()
      .map((row) => ({ ...row, heartbeat: Date.now() - row.seen < 10000 ? 'recent' : 'stale' }));
  }
  requestHandoff(agent, adapter, request, reason, { wait = true } = {}) {
    const insert = () => this.#requestHandoff(agent, adapter, request, reason);
    return wait ? insert() : this.#withoutWaiting(insert);
  }
  checkHandoff(agent, adapter, request, reason) {
    return this.#withoutWaiting(() => this.#handoffAdmission(agent, adapter, request, reason));
  }
  #handoffAdmission(agent, adapter, request, reason) {
    if (
      !['authentication', 'native_dialog', 'manual_review'].includes(reason) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(request)
    )
      throw Error('Invalid assistance request.');
    const owner = this.db.prepare('SELECT adapters,control FROM agent WHERE id=?').get(agent);
    if (!owner || owner.control !== 'enabled' || !owner.adapters.split(', ').includes(adapter))
      throw Error('Unavailable connection or adapter.');
    const prior = this.db
      .prepare(
        'SELECT agent,adapter,request,reason,state,updated FROM handoff WHERE agent=? AND request=?',
      )
      .get(agent, request);
    if (prior) {
      if (prior.reason !== reason || prior.adapter !== adapter)
        throw Error('Request ID already used.');
      return prior;
    }
    if (this.db.prepare('SELECT count(*) AS n FROM handoff WHERE agent=?').get(agent).n >= 64)
      throw Error('Assistance request limit reached.');
    if (
      this.db
        .prepare(
          "SELECT 1 FROM handoff WHERE agent=? AND adapter=? AND state IN ('waiting','human_control')",
        )
        .get(agent, adapter)
    )
      throw Error('This adapter already has a pending handoff.');
    if (
      this.db
        .prepare("SELECT 1 FROM action WHERE agent=? AND adapter=? AND outcome='running'")
        .get(agent, adapter)
    )
      throw new CoordinationError(
        'HANDOFF_OPERATIONS_PENDING',
        'Wait for outstanding adapter operations before handoff.',
        {
          retrySafe: true,
          recovery: 'Wait for the outstanding calls to settle, then retry the same request ID.',
        },
      );
  }
  #requestHandoff(agent, adapter, request, reason) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.#handoffAdmission(agent, adapter, request, reason);
      if (!prior)
        this.db
          .prepare(
            "INSERT INTO handoff(agent,adapter,request,reason,state,updated) VALUES(?,?,?,?,'waiting',?)",
          )
          .run(agent, adapter, request, reason, Date.now());
      const status = prior ?? this.handoffStatus(agent, request);
      this.db.exec('COMMIT');
      return status;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  handoffStatus(agent, request, { wait = true } = {}) {
    const read = () => this.#handoffStatus(agent, request);
    return wait ? read() : this.#withoutWaiting(read);
  }
  #handoffStatus(agent, request) {
    const row = this.db
      .prepare(
        'SELECT agent,adapter,request,reason,state,updated FROM handoff WHERE agent=? AND request=?',
      )
      .get(agent, request);
    if (!row) throw Error('Unknown assistance request.');
    return row;
  }
  pendingHandoffs() {
    return this.db
      .prepare(
        "SELECT h.agent,h.adapter,h.request,h.reason,h.state,h.updated FROM handoff h JOIN agent a ON a.id=h.agent WHERE h.state IN ('waiting','human_control') AND a.control IN ('enabled','paused') ORDER BY h.updated LIMIT 128",
      )
      .all();
  }
  decideHandoff(agent, request, decision, { wait = true } = {}) {
    const decide = () => this.#decideHandoff(agent, request, decision);
    return wait ? decide() : this.#withoutWaiting(decide);
  }
  #decideHandoff(agent, request, decision) {
    const transitions = {
      take: ['waiting', 'human_control'],
      decline: ['waiting', 'declined'],
      handback: ['human_control', 'returned'],
    };
    if (!Object.hasOwn(transitions, decision)) throw Error('Invalid handoff decision.');
    const [from, to] = transitions[decision];
    const result = this.db
      .prepare(
        `UPDATE handoff SET state=?,updated=? WHERE agent=? AND request=? AND state=?
         AND EXISTS (SELECT 1 FROM agent WHERE id=handoff.agent AND control IN ('enabled','paused'))
         RETURNING agent,adapter,request,reason,state,updated`,
      )
      .get(to, Date.now(), agent, request, from);
    if (!result)
      throw new CoordinationError('HANDOFF_CHANGED', 'Assistance request state changed.');
    return result;
  }
  history(id) {
    return this.db
      .prepare(
        'SELECT adapter,intent,started,elapsed,outcome FROM action WHERE agent=? ORDER BY id DESC LIMIT 32',
      )
      .all(id);
  }
  readSnapshot(read) {
    return this.#withoutWaiting(() => {
      this.db.exec('BEGIN');
      try {
        const snapshot = read();
        this.db.exec('COMMIT');
        return snapshot;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    });
  }
  #withCancellationFile(run) {
    try {
      const fd = openSync(
        this.cancelPath,
        constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        0o600,
      );
      try {
        const file = fstatSync(fd);
        if (
          file.isFile() &&
          file.nlink === 1 &&
          file.uid === process.getuid() &&
          !(file.mode & 0o077)
        )
          return run(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      // Wakeups are optional. The durable state and heartbeat still govern cancellation.
    }
  }
  watchCancellation(onWake) {
    return this.#withCancellationFile(() => {
      const watcher = watch(this.cancelPath, { persistent: false }, onWake);
      watcher.on('error', () => watcher.close());
      return watcher;
    });
  }
  set(id, control, { wait = true, expectedVersion } = {}) {
    const update = () => this.#setControl(id, control, expectedVersion);
    if (wait) update();
    else this.#withoutWaiting(update);
  }
  #setControl(id, control, expectedVersion) {
    if (!['enabled', 'paused', 'cancelled'].includes(control))
      throw Error('Invalid control state.');
    const { changes } = this.db
      .prepare(
        `UPDATE agent SET control=? WHERE id=? AND control NOT IN ('cancelled','closed')
         AND (?=0 OR (SELECT version FROM agent_control_version WHERE agent_control_version.agent=agent.id) IS ?)`,
      )
      .run(control, id, expectedVersion === undefined ? 0 : 1, expectedVersion ?? null);
    if (!changes) {
      if (expectedVersion !== undefined)
        throw new CoordinationError(
          'CONNECTION_CONTROL_CHANGED',
          'Runtime connection control changed while the picker was open. Review it and try again.',
        );
      throw new CoordinationError('CONNECTION_UNAVAILABLE', 'Agent has already ended.');
    }
    if (control === 'cancelled') this.#withCancellationFile((fd) => writeSync(fd, '1', 0, 'utf8'));
  }
  begin(agent, adapter, intent) {
    return this.#withoutWaiting(() => this.#recordAdmission(agent, adapter, intent));
  }
  #withoutWaiting(run, recovery = 'Retry after the control registry becomes available.') {
    this.db.exec('PRAGMA busy_timeout=0');
    try {
      return run();
    } catch (error) {
      if (sqliteBusy(error))
        throw new CoordinationError('RESOURCE_BUSY', 'The runtime control registry is busy.', {
          retrySafe: true,
          recovery,
        });
      throw error;
    } finally {
      this.db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
    }
  }
  #recordAdmission(agent, adapter, intent) {
    this.db.exec('BEGIN IMMEDIATE');
    let refusal, id;
    try {
      const row = this.db.prepare('SELECT control FROM agent WHERE id=?').get(agent);
      if (!row) throw Error('Unknown runtime connection.');
      if (row.control === 'cancelled')
        refusal = [
          'operator cancellation',
          new CoordinationError(
            'RUNTIME_CANCELLED',
            'Runtime dispatch suspended by operator cancellation.',
            {
              recovery: 'Reconnect only after the operator authorizes new work.',
            },
          ),
        ];
      else if (row.control === 'closed')
        refusal = [
          'connection ended',
          new CoordinationError('RUNTIME_CONNECTION_ENDED', 'The runtime connection is closed.', {
            recovery: 'Reconnect and observe current state before deciding what to do next.',
          }),
        ];
      else if (row.control !== 'enabled')
        refusal = [
          'operator pause',
          new CoordinationError('RUNTIME_PAUSED', 'Runtime dispatch suspended by operator.', {
            humanActionRequired: true,
            recovery:
              'Wait for the operator to resume this connection before requesting fresh work.',
          }),
        ];
      else if (
        this.db
          .prepare(
            "SELECT 1 FROM handoff WHERE agent=? AND adapter=? AND state IN ('waiting','human_control')",
          )
          .get(agent, adapter)
      )
        refusal = [
          'human handoff',
          new CoordinationError(
            'HUMAN_HANDOFF_REQUIRED',
            'Adapter suspended for human assistance.',
            {
              humanActionRequired: true,
              recovery: 'Check the assistance request and wait for an operator decision.',
            },
          ),
        ];
      else if (
        this.db
          .prepare("SELECT count(*) AS n FROM action WHERE agent=? AND outcome='running'")
          .get(agent).n >= 8
      )
        refusal = ['capacity limit', runtimeCapacityRefusal()];
      this.db.exec(
        "DELETE FROM action WHERE id IN (SELECT id FROM action WHERE outcome!='running' ORDER BY id DESC LIMIT -1 OFFSET 1023)",
      );
      id = this.db
        .prepare('INSERT INTO action(agent,adapter,intent,started,outcome) VALUES(?,?,?,?,?)')
        .run(agent, adapter, intent, Date.now(), refusal?.[0] ?? 'running').lastInsertRowid;
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    if (refusal) throw refusal[1];
    return id;
  }
  attentionSummary() {
    const counts = (sql) =>
      Object.fromEntries(
        this.db
          .prepare(sql)
          .all()
          .map((row) => [row.category, row.n]),
      );
    return {
      admissions: counts('SELECT outcome AS category,count(*) AS n FROM action GROUP BY outcome'),
      requests: counts('SELECT state AS category,count(*) AS n FROM handoff GROUP BY state'),
    };
  }
  finish(id, started, outcome, completed = performance.now()) {
    return this.#withoutWaiting(
      () =>
        this.db
          .prepare("UPDATE action SET elapsed=?,outcome=? WHERE id=? AND outcome='running'")
          .run(Math.round(completed - started), outcome, id).changes === 1,
    );
  }
  fenceClosedConnection(agent, { wait = true } = {}) {
    const fence = () =>
      this.db
        .prepare(
          "UPDATE agent SET control=CASE WHEN control='cancelled' THEN control ELSE 'closed' END,seen=? WHERE id=?",
        )
        .run(Date.now(), agent);
    return wait ? fence() : this.#withoutWaiting(fence);
  }
  end(agent, { wait = true } = {}) {
    const finalize = () => {
      this.fenceClosedConnection(agent);
      this.db
        .prepare("UPDATE action SET outcome='unknown' WHERE agent=? AND outcome='running'")
        .run(agent);
    };
    if (wait) finalize();
    else this.#withoutWaiting(finalize);
  }
  close() {
    this.db.close();
  }
}
