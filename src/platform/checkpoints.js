import { ensurePrivateSQLiteFiles } from './sqlite-files.js';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { denied, policyFor, roles } from './policy.js';
function fail() {
  throw Error('CHECKPOINT_REFUSED');
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
export function openCheckpoints({ directory, secret }) {
  if (!Buffer.isBuffer(secret) || secret.length < 32) fail();
  const key = Buffer.from(secret);
  const info = lstatSync(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077
  )
    fail();
  function open(name) {
    const path = join(directory, name);
    if (!ensurePrivateSQLiteFiles(path)) fail();
    const db = new DatabaseSync(path);
    try {
      db.exec(
        'PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;',
      );
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  let lock,
    db,
    closed = false;
  const live = new Set();
  const mac = (label, value) =>
    createHmac('sha256', key)
      .update(label + '\0' + JSON.stringify(canonical(value)))
      .digest('hex');
  try {
    lock = open('checkpoint-lock.sqlite');
    lock.exec('BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS owner(id INTEGER);');
    db = open('checkpoints.sqlite');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (![0, 1].includes(version)) fail();
    db.exec(`CREATE TABLE IF NOT EXISTS keycheck(value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS objective(id TEXT PRIMARY KEY,scope TEXT NOT NULL,attempt TEXT NOT NULL,state TEXT NOT NULL,steps INTEGER NOT NULL,pending TEXT);
      CREATE TABLE IF NOT EXISTS action(id TEXT, action TEXT, PRIMARY KEY(id,action));
      CREATE TABLE IF NOT EXISTS budget(id TEXT PRIMARY KEY, deadline INTEGER NOT NULL,
        operations INTEGER NOT NULL, attempts INTEGER NOT NULL, modelCalls INTEGER NOT NULL,
        tokens INTEGER NOT NULL, outstanding TEXT);
      CREATE TABLE IF NOT EXISTS evidence(id TEXT,attempt TEXT,digest TEXT,state TEXT,recorded INTEGER);
      CREATE TABLE IF NOT EXISTS retired(id TEXT PRIMARY KEY,attempt TEXT NOT NULL,
        evidence TEXT NOT NULL,disposition TEXT NOT NULL,recorded INTEGER NOT NULL);`);
    const marker = mac('keycheck', 'agentlane-checkpoints-v1');
    const priorKey = db.prepare('SELECT value FROM keycheck').get();
    if (priorKey && priorKey.value !== marker) fail();
    if (!priorKey) db.prepare('INSERT INTO keycheck VALUES(?)').run(marker);
    // Older stores recorded acknowledgement, but not whether the expected
    // website marker was ever observed. Require proof of the last step again.
    if (
      !db
        .prepare('PRAGMA table_info(objective)')
        .all()
        .some((c) => c.name === 'verification')
    ) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE objective ADD COLUMN verification TEXT;
        UPDATE objective SET verification=(SELECT action FROM action
          WHERE action.id=objective.id ORDER BY rowid DESC LIMIT 1)
          WHERE state IN ('dispatched','unknown');
        COMMIT;`);
    }
    db.exec('PRAGMA user_version=1');
    db.exec("UPDATE objective SET state='unknown' WHERE pending IS NOT NULL");
  } catch {
    db?.close();
    lock?.close();
    key.fill(0);
    fail();
  }
  function transaction(fn) {
    if (closed) fail();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch {
      db.exec('ROLLBACK');
      fail();
    }
  }
  function begin({ id, policy, objective, goal, boundary }) {
    if (
      (boundary !== undefined &&
        (typeof boundary !== 'string' || !boundary || boundary.length > 192)) ||
      typeof id !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,100}$/.test(id) ||
      typeof objective !== 'string' ||
      objective.length > 8192 ||
      !objective.length ||
      !goal ||
      !roles.includes(goal.role) ||
      typeof goal.name !== 'string' ||
      goal.name.length > 160 ||
      Object.keys(goal).some((k) => !['role', 'name'].includes(k))
    )
      fail();
    const checked = policyFor(policy);
    const { expiresAt, ...constraints } = checked;
    const identity = mac('id', id),
      scope = mac('scope', {
        constraints,
        objective,
        goal,
        ...(boundary === undefined ? {} : { boundary }),
      });
    if (live.has(identity)) fail();
    transaction(() => {
      const prior = db.prepare('SELECT scope,state FROM objective WHERE id=?').get(identity);
      if (prior && (prior.state === 'retired' || prior.scope !== scope)) fail();
      // A previous handle may have lost its final write to a SQLite reader.
      // Treat its dispatch intent like a process death, even in this process.
      if (prior?.state === 'dispatched')
        db.prepare("UPDATE objective SET state='unknown' WHERE id=? AND pending IS NOT NULL").run(
          identity,
        );
      if (!prior) {
        if (
          db.prepare("SELECT count(*) AS n FROM objective WHERE state<>'retired'").get().n >= 512 ||
          db.prepare('SELECT count(*) AS n FROM objective').get().n >= 65536
        )
          fail();
        db.prepare(
          "INSERT INTO objective(id,scope,attempt,state,steps) VALUES(?,?,?,'ready',0)",
        ).run(identity, scope, randomUUID());
      }
      // Sessions may be renewed. The objective's independent clock and
      // reservations must never reset. A pre-accounting store cannot prove
      // remaining capacity, so it may verify but never spend on new actions.
      db.prepare('INSERT OR IGNORE INTO budget VALUES(?,?,0,?,0,0,?)').run(
        identity,
        Date.now() + checked.budgets.ms,
        prior ? checked.budgets.steps : 0,
        prior ? 'legacy' : null,
      );
    });
    let released = false;
    const row = () => {
      if (closed || released) fail();
      return db.prepare('SELECT * FROM objective WHERE id=?').get(identity);
    };
    const account = () => {
      if (closed || released) fail();
      return db
        .prepare(
          'SELECT deadline,operations,attempts,modelCalls,tokens,outstanding FROM budget WHERE id=?',
        )
        .get(identity);
    };
    const deadline = account().deadline;
    live.add(identity);
    const available = () => {
      const state = row().state;
      if (state === 'unknown' || state === 'verified') fail();
      if (Date.now() >= Math.min(deadline, checked.expiresAt)) throw denied('BUDGET_EXHAUSTED');
    };
    const actionHash = (actionId) => {
      if (typeof actionId !== 'string' || !checked.actions.some((a) => a.id === actionId)) fail();
      return mac('action', actionId);
    };
    const awaiting = (current) => {
      if (!current.verification) return;
      const rule = checked.actions.find((a) => actionHash(a.id) === current.verification);
      if (!rule) fail();
      if (rule.expect || rule.mode === 'click') return rule.id;
    };
    return {
      get attempt() {
        return row().attempt;
      },
      get state() {
        return row().state;
      },
      get steps() {
        return row().steps;
      },
      get awaiting() {
        return awaiting(row());
      },
      get budget() {
        const { outstanding, ...usage } = account();
        return Object.freeze({ ...usage, usageUnknown: !!outstanding });
      },
      get outstandingInference() {
        const request = account().outstanding;
        return request?.length === 36 ? request : undefined;
      },
      chargeOperation() {
        available();
        const result = db
          .prepare('UPDATE budget SET operations=operations+1 WHERE id=? AND operations<?')
          .run(identity, checked.budgets.operations);
        if (!result.changes) throw denied('BUDGET_EXHAUSTED');
      },
      reserveModel(estimate) {
        available();
        if (!Number.isSafeInteger(estimate) || estimate <= 0) fail();
        const request = randomUUID();
        const result = db
          .prepare(
            'UPDATE budget SET modelCalls=modelCalls+1,outstanding=? WHERE id=? AND outstanding IS NULL AND modelCalls<? AND tokens+?<=?',
          )
          .run(request, identity, checked.budgets.modelCalls, estimate, checked.budgets.tokens);
        if (!result.changes)
          throw denied(account().outstanding ? 'MODEL_USAGE_UNKNOWN' : 'BUDGET_EXHAUSTED');
        return request;
      },
      recordUsage(request, inputTokens, outputTokens) {
        if (typeof request !== 'string' || request.length !== 36) fail();
        if (
          ![inputTokens, outputTokens].every(
            (n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000000,
          )
        )
          fail();
        row();
        const tokens = inputTokens + outputTokens;
        const result = db
          .prepare(
            'UPDATE budget SET tokens=tokens+?,outstanding=NULL WHERE id=? AND outstanding=?',
          )
          .run(tokens, identity, request);
        if (!result.changes) fail();
        if (
          account().tokens > checked.budgets.tokens ||
          outputTokens > checked.budgets.outputTokens
        )
          throw denied('BUDGET_EXHAUSTED');
      },
      used(actionId) {
        const hash = actionHash(actionId);
        row();
        return Boolean(
          db.prepare('SELECT 1 FROM action WHERE id=? AND action=?').get(identity, hash),
        );
      },
      before(actionId) {
        const hash = actionHash(actionId);
        available();
        if (account().attempts >= checked.budgets.steps) throw denied('BUDGET_EXHAUSTED');
        transaction(() => {
          const current = row();
          if (Date.now() >= Math.min(deadline, checked.expiresAt)) fail();
          if (
            !['ready', 'dispatched'].includes(current.state) ||
            current.pending ||
            awaiting(current) ||
            current.steps >= checked.budgets.steps ||
            db.prepare('SELECT 1 FROM action WHERE id=? AND action=?').get(identity, hash)
          )
            fail();
          db.prepare('INSERT INTO action VALUES(?,?)').run(identity, hash);
          db.prepare('UPDATE budget SET attempts=attempts+1 WHERE id=?').run(identity);
          db.prepare("UPDATE objective SET state='dispatched',pending=?,attempt=? WHERE id=?").run(
            hash,
            randomUUID(),
            identity,
          );
        });
      },
      refused() {
        transaction(() => {
          const current = row();
          if (!current.pending || current.state !== 'dispatched') fail();
          db.prepare('DELETE FROM action WHERE id=? AND action=?').run(identity, current.pending);
          db.prepare(
            "UPDATE objective SET state=CASE WHEN steps=0 THEN 'ready' ELSE 'dispatched' END,pending=NULL WHERE id=?",
          ).run(identity);
        });
      },
      conflicted() {
        transaction(() => {
          const current = row();
          if (
            !current.pending ||
            current.state !== 'dispatched' ||
            !checked.actions.some((a) => a.receipt && actionHash(a.id) === current.pending)
          )
            fail();
          // A different attempt may own the effect. Keep the action spent
          // and require evidence on resume, without crediting a local step.
          db.prepare('UPDATE objective SET verification=pending,pending=NULL WHERE id=?').run(
            identity,
          );
        });
      },
      committed() {
        transaction(() => {
          const current = row();
          if (!current.pending || current.state !== 'dispatched') fail();
          db.prepare(
            'UPDATE objective SET verification=pending,pending=NULL,steps=steps+1 WHERE id=?',
          ).run(identity);
        });
      },
      stepVerified(actionId) {
        transaction(() => {
          const current = row();
          if (
            current.state !== 'dispatched' ||
            current.pending ||
            !actionId ||
            awaiting(current) !== actionId
          )
            fail();
          db.prepare('UPDATE objective SET verification=NULL WHERE id=?').run(identity);
        });
      },
      verified() {
        transaction(() => {
          const current = row();
          if (current.pending || !['ready', 'dispatched'].includes(current.state)) fail();
          db.prepare("UPDATE objective SET state='verified',verification=NULL WHERE id=?").run(
            identity,
          );
        });
      },
      close() {
        if (released) return;
        try {
          if (!closed) {
            const current = row();
            if (current.pending && current.state !== 'unknown')
              db.prepare("UPDATE objective SET state='unknown' WHERE id=?").run(identity);
          }
        } finally {
          // A failed close must not strand this run in the in-memory set.
          // The durable pending intent remains the barrier to redispatch.
          released = true;
          live.delete(identity);
        }
      },
    };
  }
  return {
    begin,
    retention() {
      if (closed) fail();
      const detail = db
        .prepare("SELECT count(*) AS n FROM objective WHERE state<>'retired'")
        .get().n;
      const tombstones = db
        .prepare("SELECT count(*) AS n FROM objective WHERE state='retired'")
        .get().n;
      return Object.freeze({
        detail,
        tombstones,
        live: live.size,
        detailLimit: 512,
        identityLimit: 65536,
      });
    },
    retire({ id, attempt, evidenceSha256, disposition = 'retired' }) {
      if (
        typeof id !== 'string' ||
        !/^[A-Za-z0-9_.-]{1,100}$/.test(id) ||
        !/^[0-9a-f]{64}$/.test(evidenceSha256) ||
        !['retired', 'abandoned_unknown'].includes(disposition)
      )
        fail();
      const identity = mac('id', id);
      if (live.has(identity)) fail();
      transaction(() => {
        const current = db.prepare('SELECT * FROM objective WHERE id=?').get(identity);
        if (!current || current.state === 'retired' || current.attempt !== attempt) fail();
        const budget = db.prepare('SELECT outstanding FROM budget WHERE id=?').get(identity);
        const unresolved =
          current.state === 'unknown' ||
          current.pending ||
          current.verification ||
          budget?.outstanding ||
          !['ready', 'verified'].includes(current.state);
        if (unresolved && disposition !== 'abandoned_unknown') fail();
        db.prepare('INSERT INTO retired VALUES(?,?,?,?,?)').run(
          identity,
          attempt,
          evidenceSha256,
          disposition,
          Date.now(),
        );
        for (const table of ['action', 'budget', 'evidence'])
          db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(identity);
        // Older readers compare scope before allowing a run. Retaining this
        // sentinel row makes them reject the old ID even without migration support.
        db.prepare(
          "UPDATE objective SET scope=?,state='retired',steps=0,pending=NULL,verification=NULL WHERE id=?",
        ).run(mac('retired', identity), identity);
      });
      return Object.freeze({ attempt, disposition, replayBlocked: true });
    },
    compact() {
      if (closed || live.size) fail();
      db.exec('VACUUM');
      return Object.freeze({ compacted: true });
    },
    reconcile({ id, attempt, evidenceSha256, state }) {
      if (!/^[0-9a-f]{64}$/.test(evidenceSha256) || !['dispatched', 'verified'].includes(state))
        fail();
      const identity = mac('id', id);
      if (live.has(identity)) fail();
      transaction(() => {
        const current = db.prepare('SELECT * FROM objective WHERE id=?').get(identity);
        if (!current || current.attempt !== attempt || current.state !== 'unknown') fail();
        db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?)').run(
          identity,
          attempt,
          evidenceSha256,
          state,
          Date.now(),
        );
        db.prepare(
          'UPDATE objective SET state=?,verification=?,pending=NULL,steps=steps+1 WHERE id=?',
        ).run(state, state === 'dispatched' ? current.pending : null, identity);
      });
    },
    close() {
      if (closed) return;
      let failure;
      try {
        db.exec("UPDATE objective SET state='unknown' WHERE pending IS NOT NULL");
      } catch (error) {
        failure = error;
      } finally {
        // A blocked final write must not retain the store's process lock or
        // leave old handles usable. Durable pending intents still fence replay
        // and become unknown when a replacement store opens successfully.
        closed = true;
        for (const connection of [db, lock]) {
          try {
            connection.close();
          } catch (error) {
            failure ??= error;
          }
        }
        live.clear();
        key.fill(0);
      }
      if (failure) throw failure;
    },
  };
}
