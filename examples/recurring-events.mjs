// Trusted local operator example. Browser work is performed by the existing worker.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { openSync, closeSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import {
  validateConfig,
  configHash,
  submitCollection,
  assertFleetConfig,
} from '../src/platform/worker.js';
const fail = (code) => {
  throw Object.assign(Error(code), { code });
};
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
export const eventFields = Object.freeze(
  [
    { name: 'title', role: 'heading', type: 'string' },
    { name: 'eventId', role: 'text', type: 'string', prefix: 'Event ID' },
    { name: 'date', role: 'text', type: 'string', prefix: 'Date' },
    { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  ].map(Object.freeze),
);
export function exampleManifests(path = '/events') {
  return [1, 2].map((sequence) =>
    Object.freeze({
      id: 'events-cycle-' + sequence,
      sequence,
      jobs: Object.freeze([Object.freeze({ id: 'events-occurrence-' + sequence, path })]),
    }),
  );
}
function privateFile(path, directory = false) {
  const s = lstatSync(path);
  if (
    s.isSymbolicLink() ||
    s.uid !== process.getuid() ||
    s.mode & 0o077 ||
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1)
  )
    fail('PRIVATE_LEDGER_REQUIRED');
}
export function openEventLedger({ directory, config: input }) {
  const config = validateConfig(input);
  privateFile(directory, true);
  function database(name) {
    const path = join(directory, name);
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    privateFile(path);
    for (const suffix of ['-wal', '-shm', '-journal'])
      try {
        privateFile(path + suffix);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    const db = new DatabaseSync(path);
    try {
      db.exec(
        'PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON',
      );
      return db;
    } catch (e) {
      db.close();
      throw e;
    }
  }
  let lock,
    db,
    closed = false;
  try {
    lock = database('writer.sqlite');
    lock.exec('BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS owner(id INTEGER)');
    db = database('events.sqlite');
    db.exec(`CREATE TABLE IF NOT EXISTS grant_record(hash TEXT);
 CREATE TABLE IF NOT EXISTS batch(id TEXT PRIMARY KEY,digest TEXT NOT NULL,sequence INTEGER UNIQUE NOT NULL,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS occurrence(id TEXT PRIMARY KEY,batch TEXT NOT NULL,path TEXT NOT NULL,phase TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipt(job TEXT PRIMARY KEY,batch TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,attempt TEXT,epoch INTEGER,evidence TEXT);
 CREATE TABLE IF NOT EXISTS staged_receipt(job TEXT PRIMARY KEY,batch TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,attempt TEXT,epoch INTEGER,evidence TEXT);
 CREATE TABLE IF NOT EXISTS event(origin TEXT,event_id TEXT,sequence INTEGER,title TEXT,date TEXT,venue TEXT,PRIMARY KEY(origin,event_id));
 CREATE TABLE IF NOT EXISTS decision(batch TEXT,job TEXT,state TEXT,attempt TEXT,epoch INTEGER,recorded INTEGER);`);
    const prior = db.prepare('SELECT hash FROM grant_record').get();
    if (prior && prior.hash !== configHash(config)) fail('CONFIG_MISMATCH');
    if (!prior) db.prepare('INSERT INTO grant_record VALUES(?)').run(configHash(config));
  } catch (e) {
    db?.close();
    lock?.close();
    throw e;
  }
  function tx(fn) {
    if (closed) fail('LEDGER_CLOSED');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function manifest(value) {
    if (
      !value ||
      Object.keys(value).some((k) => !['id', 'sequence', 'jobs'].includes(k)) ||
      !id(value.id) ||
      !Number.isSafeInteger(value.sequence) ||
      value.sequence < 1 ||
      !Array.isArray(value.jobs) ||
      !value.jobs.length ||
      value.jobs.length > 16
    )
      fail('INVALID_BATCH');
    const jobs = value.jobs.map((j) => {
      if (
        !j ||
        Object.keys(j).some((k) => !['id', 'path'].includes(k)) ||
        !id(j.id) ||
        !config.paths.includes(j.path)
      )
        fail('INVALID_BATCH');
      return { id: j.id, path: j.path };
    });
    if (
      new Set(jobs.map((j) => j.id)).size !== jobs.length ||
      new Set(jobs.map((j) => j.path)).size !== jobs.length
    )
      fail('INVALID_BATCH');
    return { id: value.id, sequence: value.sequence, jobs };
  }
  function remember(batch, job, state) {
    tx(() => {
      const prior = db
        .prepare(
          'SELECT state,attempt,epoch FROM decision WHERE batch=? AND job=? ORDER BY rowid DESC LIMIT 1',
        )
        .get(batch, job.id);
      if (
        prior &&
        prior.state === state.state &&
        prior.attempt === state.attempt &&
        prior.epoch === state.epoch
      )
        return;
      if (db.prepare('SELECT count(*) AS n FROM decision').get().n >= 8192) fail('LEDGER_FULL');
      db.prepare('INSERT INTO decision VALUES(?,?,?,?,?,?)').run(
        batch,
        job.id,
        state.state,
        state.attempt ?? null,
        state.epoch ?? null,
        Date.now(),
      );
    });
  }
  function batch(fleet, input) {
    assertFleetConfig(fleet, config);
    if (closed) fail('LEDGER_CLOSED');
    const m = manifest(input),
      digest = hash(m);
    tx(() => {
      const prior = db.prepare('SELECT * FROM batch WHERE id=?').get(m.id);
      if (prior) {
        if (prior.digest !== digest) fail('BATCH_CONFLICT');
        return;
      }
      if (db.prepare('SELECT count(*) AS n FROM batch').get().n >= 64) fail('LEDGER_FULL');
      const last = db
        .prepare("SELECT coalesce(max(sequence),0) AS n FROM batch WHERE state='committed'")
        .get().n;
      if (
        m.sequence !== last + 1 ||
        db.prepare("SELECT 1 FROM batch WHERE state<>'committed'").get()
      )
        fail('BATCH_ORDER');
      for (const j of m.jobs)
        if (db.prepare('SELECT 1 FROM occurrence WHERE id=?').get(j.id)) fail('OCCURRENCE_REUSED');
      db.prepare("INSERT INTO batch VALUES(?,?,?,'pending')").run(m.id, digest, m.sequence);
      for (const j of m.jobs)
        db.prepare("INSERT INTO occurrence VALUES(?,?,?,'new')").run(j.id, m.id, j.path);
    });
    const prior = db.prepare('SELECT state FROM batch WHERE id=?').get(m.id);
    if (prior.state === 'committed')
      return { state: 'committed', sequence: m.sequence, receipts: m.jobs.length, reused: true };
    // Inspect every retained status before issuing any further submissions.
    for (const j of m.jobs) {
      const state = fleet.status(j.id);
      if (state && ['unknown', 'cancelled', 'failed', 'blocked'].includes(state.state)) {
        remember(m.id, j, state);
        fail('BATCH_BLOCKED');
      }
      const phase = db.prepare('SELECT phase FROM occurrence WHERE id=?').get(j.id).phase;
      if (!state && phase !== 'new') fail('RECEIPT_MISSING');
    }
    for (const j of m.jobs) {
      const phase = db.prepare('SELECT phase FROM occurrence WHERE id=?').get(j.id).phase;
      if (phase === 'new')
        tx(() => db.prepare("UPDATE occurrence SET phase='reserved' WHERE id=?").run(j.id));
      try {
        submitCollection(fleet, config, {
          id: j.id,
          path: j.path,
          records: { container: 'article', limit: 8 },
          fields: eventFields,
        });
      } catch (e) {
        if (
          ['QUEUE_FULL', 'REVOKED', 'DEPENDENCY_MISSING', 'INVALID_JOB'].includes(e.code) &&
          phase === 'new'
        )
          tx(() => db.prepare("UPDATE occurrence SET phase='new' WHERE id=?").run(j.id));
        throw e;
      }
      tx(() => db.prepare("UPDATE occurrence SET phase='acknowledged' WHERE id=?").run(j.id));
    }
    const statuses = m.jobs.map((j) => fleet.status(j.id, { includePrivate: true }));
    if (statuses.some((s) => !s)) fail('RECEIPT_MISSING');
    for (let i = 0; i < statuses.length; i++)
      if (['unknown', 'cancelled', 'failed', 'blocked'].includes(statuses[i].state)) {
        remember(m.id, m.jobs[i], statuses[i]);
        fail('BATCH_BLOCKED');
      }
    tx(() => {
      for (const state of statuses.filter((s) => s.state === 'succeeded')) {
        const encoded = JSON.stringify(state.result);
        if (!encoded || Buffer.byteLength(encoded) > 65536) fail('INVALID_RECEIPT');
        const digest = hash(state.result),
          prior = db.prepare('SELECT digest FROM staged_receipt WHERE job=?').get(state.id);
        if (prior && prior.digest !== digest) fail('RECEIPT_CONFLICT');
        if (!prior)
          db.prepare('INSERT INTO staged_receipt VALUES(?,?,?,?,?,?,?)').run(
            state.id,
            m.id,
            digest,
            encoded,
            state.attempt ?? null,
            state.epoch ?? null,
            state.evidence ?? null,
          );
      }
    });
    if (statuses.some((s) => s.state !== 'succeeded'))
      return { state: 'pending', sequence: m.sequence, receipts: 0, reused: false };
    const events = new Map();
    for (const s of statuses) {
      const result = s.result;
      if (
        !result ||
        Object.keys(result).sort().join(',') !== 'extent,records' ||
        result.extent !== 'viewport' ||
        !Array.isArray(result.records) ||
        !result.records.length ||
        result.records.length > 8
      )
        fail('INVALID_RECEIPT');
      for (const row of result.records) {
        if (
          !row ||
          Object.keys(row).sort().join(',') !== 'date,eventId,title,venue' ||
          !Object.values(row).every(
            (v) =>
              typeof v === 'string' &&
              v.length > 0 &&
              v.length <= 160 &&
              v === v.trim().replace(/\s+/gu, ' ') &&
              !/[\p{Cc}\p{Cf}]/u.test(v),
          ) ||
          !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(row.eventId) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          !Number.isFinite(Date.parse(row.date)) ||
          new Date(row.date).toISOString().slice(0, 10) !== row.date
        )
          fail('INVALID_RECEIPT');
        const clean = { eventId: row.eventId, title: row.title, date: row.date, venue: row.venue };
        const key = JSON.stringify([config.origin, row.eventId]);
        if (events.has(key) && hash(events.get(key)) !== hash(clean)) fail('EVENT_CONFLICT');
        events.set(key, clean);
      }
    }
    tx(() => {
      const next = [...events.keys()].filter(
        (key) =>
          !db.prepare('SELECT 1 FROM event WHERE origin=? AND event_id=?').get(...JSON.parse(key)),
      ).length;
      if (db.prepare('SELECT count(*) AS n FROM event').get().n + next > 16384) fail('LEDGER_FULL');
      for (const s of statuses)
        db.prepare('INSERT INTO receipt VALUES(?,?,?,?,?,?,?)').run(
          s.id,
          m.id,
          hash(s.result),
          JSON.stringify(s.result),
          s.attempt ?? null,
          s.epoch ?? null,
          s.evidence ?? null,
        );
      for (const row of events.values())
        db.prepare(
          'INSERT INTO event VALUES(?,?,?,?,?,?) ON CONFLICT(origin,event_id) DO UPDATE SET sequence=excluded.sequence,title=excluded.title,date=excluded.date,venue=excluded.venue WHERE excluded.sequence>event.sequence',
        ).run(config.origin, row.eventId, m.sequence, row.title, row.date, row.venue);
      db.prepare("UPDATE batch SET state='committed' WHERE id=?").run(m.id);
    });
    return {
      state: 'committed',
      sequence: m.sequence,
      receipts: statuses.length,
      events: events.size,
      reused: false,
    };
  }
  return {
    batch,
    events() {
      if (closed) fail('LEDGER_CLOSED');
      return db
        .prepare(
          'SELECT origin,event_id AS eventId,sequence,title,date,venue FROM event ORDER BY origin,event_id',
        )
        .all();
    },
    audit() {
      if (closed) fail('LEDGER_CLOSED');
      return {
        retainedReceipts: db.prepare('SELECT count(*) AS n FROM staged_receipt').get().n,
        decisions: db.prepare('SELECT count(*) AS n FROM decision').get().n,
      };
    },
    receipts() {
      if (closed) fail('LEDGER_CLOSED');
      return db
        .prepare('SELECT job,batch,digest,attempt,epoch,evidence FROM receipt ORDER BY rowid')
        .all();
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
      lock.close();
    },
  };
}
