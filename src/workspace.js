import { privateSQLiteFiles } from './platform/sqlite-files.js';
import { DatabaseSync } from 'node:sqlite';
import { constants, openSync, closeSync, fstatSync, readSync, mkdirSync, lstatSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CoordinationError } from '../extension/errors.js';

const maxBytes = 64 * 1024;
const maxDocuments = 32;
const busyTimeoutMs = 2000;
export const sqliteBusy = (error) => [5, 6].includes(error.errcode & 0xff);

export class WorkspaceCommitRolledBack extends CoordinationError {
  constructor() {
    super('RESOURCE_BUSY', 'A workspace reader delayed the staged commit.', {
      retrySafe: true,
      recovery: 'Observe the current document when the workspace is available.',
    });
  }
}

class WorkspaceWriterBusy extends CoordinationError {
  constructor() {
    super('RESOURCE_BUSY', 'Another writer is holding the staged workspace.', {
      retrySafe: true,
      recovery: 'Read the current version when the workspace is available.',
    });
  }
}

// Only the human-side launcher supplies filesystem paths. MCP calls use document names.
function importText(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > maxBytes) throw Error('Expected a small regular file.');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    const after = fstatSync(fd, { bigint: true });
    if (BigInt(count) !== before.size || before.ctimeNs !== after.ctimeNs)
      throw Error('Source changed during import.');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, count),
    );
  } finally {
    closeSync(fd);
  }
}

export function validateBody(body) {
  if (
    typeof body !== 'string' ||
    !body.isWellFormed() ||
    body.includes('\0') ||
    Buffer.byteLength(body) > maxBytes
  )
    throw Error('Expected up to 65536 bytes of UTF-8 text.');
}

export function ensureWorkspaceJobTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS job (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, steps TEXT, total INTEGER NOT NULL,
    progress INTEGER DEFAULT 0, priority INTEGER NOT NULL, state TEXT NOT NULL,
    submitted INTEGER NOT NULL, updated INTEGER NOT NULL, error TEXT
  );
  CREATE TABLE IF NOT EXISTS reviewed_step(id TEXT PRIMARY KEY, step INTEGER NOT NULL, approved INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS worker_sample(
    id INTEGER PRIMARY KEY CHECK(id=1), seen INTEGER NOT NULL, rss INTEGER NOT NULL,
    admission TEXT NOT NULL
  )`);
}

export class Workspace {
  constructor(directory, sources = [], { waitForLocks = true } = {}) {
    this.lockTimeoutMs = waitForLocks ? busyTimeoutMs : 0;
    if (sources.length > maxDocuments) throw Error('Document limit exceeded.');
    if (sources.length) mkdirSync(directory, { mode: 0o700 });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Workspace must be a private directory owned by this user.');
    const path = join(resolve(directory), 'workspace.sqlite');
    if (sources.length) closeSync(openSync(path, 'wx', 0o600));
    if (!privateSQLiteFiles(path)) throw Error('Expected a workspace database owned by this user.');
    this.db = new DatabaseSync(path, { readOnly: false });
    try {
      this.db.exec(`PRAGMA busy_timeout=${this.lockTimeoutMs}`);
      if (!sources.length && this.#hasCurrentSchema()) {
        this.list();
        return;
      }
      this.db.exec('BEGIN IMMEDIATE');
      if (sources.length) {
        this.db.exec(
          'CREATE TABLE document(name TEXT PRIMARY KEY, original TEXT NOT NULL, body TEXT NOT NULL, version INTEGER NOT NULL)',
        );
        const add = this.db.prepare('INSERT INTO document VALUES (?, ?, ?, 1)');
        for (const source of sources) {
          const { name, body } =
            typeof source === 'string'
              ? { name: basename(source), body: importText(source) }
              : source;
          if (
            typeof name !== 'string' ||
            !name ||
            name !== basename(name) ||
            Buffer.byteLength(name) > 255 ||
            /[\x00-\x1f]/.test(name)
          )
            throw Error('Invalid document name.');
          validateBody(body);
          add.run(name, body, body);
        }
        ensureWorkspaceJobTables(this.db);
      }
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS ownership(id INTEGER PRIMARY KEY CHECK(id=1), held INTEGER NOT NULL); INSERT OR IGNORE INTO ownership(id,held) VALUES(1,0)',
      );
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS permission(id INTEGER PRIMARY KEY CHECK(id=1), review INTEGER NOT NULL); INSERT OR IGNORE INTO permission VALUES(1,0)',
      );
      if (!this.#ownershipHasEpoch())
        this.db.exec('ALTER TABLE ownership ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0');
      this.list();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  #ownershipHasEpoch() {
    return this.db
      .prepare('PRAGMA table_info(ownership)')
      .all()
      .some(({ name }) => name === 'epoch');
  }
  #hasCurrentSchema() {
    if (!this.#ownershipHasEpoch()) return false;
    if (
      !this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='permission'").get()
    )
      return false;
    // Missing singleton rows still need the transactional repair path.
    return Boolean(
      this.db
        .prepare(
          'SELECT held, epoch, review FROM ownership JOIN permission ON permission.id=1 WHERE ownership.id=1',
        )
        .get(),
    );
  }
  list() {
    return this.db.prepare('SELECT name, version FROM document ORDER BY name').all();
  }
  read(name) {
    const row = this.db.prepare('SELECT body,version FROM document WHERE name=?').get(name);
    if (!row) throw Error('Unknown document.');
    return row;
  }
  documentVersionMatches(name, version) {
    return Boolean(
      this.db.prepare('SELECT 1 FROM document WHERE name=? AND version=?').get(name, version),
    );
  }
  editorSnapshot(name) {
    const row = this.db
      .prepare(
        `SELECT document.body, document.version, ownership.epoch, ownership.held
       FROM document JOIN ownership ON ownership.id=1 WHERE document.name=?`,
      )
      .get(name);
    if (!row) throw Error('Unknown document.');
    return row;
  }
  editorRevisionMatches(name, version, epoch) {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM document JOIN ownership ON ownership.id=1
         WHERE document.name=? AND document.version=? AND ownership.epoch=?`,
        )
        .get(name, version, epoch),
    );
  }
  isHeld() {
    return this.ownership().held;
  }
  ownership() {
    const { held, epoch } = this.db.prepare('SELECT held,epoch FROM ownership WHERE id=1').get();
    return { held: Boolean(held), epoch };
  }
  requireAgentControl() {
    if (this.isHeld()) throw Error('Human has taken over this workspace.');
  }
  ownershipEpoch() {
    return this.ownership().epoch;
  }
  admissionEpoch() {
    // Never wait for another transaction before taking the admission snapshot.
    // A reserved writer still permits this read. An exclusive lock does not.
    this.db.exec('PRAGMA busy_timeout=0');
    try {
      return this.ownershipEpoch();
    } catch (error) {
      if (sqliteBusy(error)) throw new WorkspaceWriterBusy();
      throw error;
    } finally {
      this.db.exec(`PRAGMA busy_timeout=${this.lockTimeoutMs}`);
    }
  }
  hold(held, expectedEpoch = null) {
    const desired = held ? 1 : 0;
    const result = this.db
      .prepare(
        'UPDATE ownership SET held=?,epoch=epoch+1 WHERE id=1 AND held!=? AND (? IS NULL OR epoch=?)',
      )
      .run(desired, desired, expectedEpoch, expectedEpoch);
    if (expectedEpoch !== null && !result.changes)
      throw Error('Workspace ownership changed. Reopen the workspace controls.');
  }
  requiresReview() {
    return Boolean(this.db.prepare('SELECT review FROM permission WHERE id=1').get().review);
  }
  setReview(required) {
    this.db.prepare('UPDATE permission SET review=? WHERE id=1').run(required ? 1 : 0);
  }
  async transactionWhenAvailable(run, signal, { retryAfterRollback } = {}) {
    const deadline = performance.now() + busyTimeoutMs;
    let retryDelay = 20;
    let retryableRefusal;
    for (;;) {
      if (signal?.aborted)
        throw new CoordinationError(
          'OPERATION_CANCELLED',
          'The workspace request was cancelled before writing.',
        );
      if (retryableRefusal && performance.now() >= deadline) throw retryableRefusal;
      try {
        return this.transaction(run, { waitForWriter: false, waitForCommit: false });
      } catch (error) {
        const remaining = deadline - performance.now();
        if (
          remaining <= 0 ||
          (!(error instanceof WorkspaceWriterBusy) && !retryAfterRollback?.(error))
        )
          throw error;
        retryableRefusal = error;
        try {
          await delay(Math.min(retryDelay, remaining), undefined, { signal });
        } catch (waitError) {
          if (!signal?.aborted) throw waitError;
        }
        retryDelay = Math.min(retryDelay * 2, 100);
      }
    }
  }
  transaction(run, { waitForCommit = true, waitForWriter = true } = {}) {
    if (waitForWriter) this.db.exec('BEGIN IMMEDIATE');
    else {
      this.db.exec('PRAGMA busy_timeout=0');
      try {
        this.db.exec('BEGIN IMMEDIATE');
      } catch (error) {
        if (sqliteBusy(error)) throw new WorkspaceWriterBusy();
        throw error;
      } finally {
        this.db.exec(`PRAGMA busy_timeout=${this.lockTimeoutMs}`);
      }
    }
    let nonblockingCommit = false;
    try {
      const result = run();
      if (!waitForCommit) {
        this.db.exec('PRAGMA busy_timeout=0');
        nonblockingCommit = true;
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (nonblockingCommit && sqliteBusy(error)) throw new WorkspaceCommitRolledBack();
      throw error;
    } finally {
      if (nonblockingCommit) this.db.exec(`PRAGMA busy_timeout=${this.lockTimeoutMs}`);
    }
  }
  edit(name, version, body, reviewed = false, epoch = null) {
    if (!reviewed && this.requiresReview())
      throw Error('Human review required. Submit a staged edit job.');
    this.requireAgentControl();
    validateBody(body);
    const row = this.db
      .prepare(
        'UPDATE document SET body=?, version=version+1 WHERE name=? AND version=? AND (SELECT held FROM ownership WHERE id=1)=0 AND ((SELECT review FROM permission WHERE id=1)=0 OR ?=1) AND (? IS NULL OR (SELECT epoch FROM ownership WHERE id=1)=?) RETURNING version',
      )
      .get(body, name, version, reviewed ? 1 : 0, epoch, epoch);
    if (!row) throw Error('Document missing or version changed. Read before retrying.');
    return row;
  }
  changes(name) {
    const row = this.db
      .prepare('SELECT original,body,version FROM document WHERE name=?')
      .get(name);
    if (!row) throw Error('Unknown document.');
    return row;
  }
  close() {
    this.db.close();
  }
}
