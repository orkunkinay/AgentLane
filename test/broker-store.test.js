import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, readFile, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BrokerAlreadyRunningError, openBrokerStore } from '../src/broker-store.js';

test('schema 1 migration preserves known receipts and refuses to replay a queued input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-v1-'));
  const path = join(dir, 'operations.sqlite');
  let legacy, store;
  try {
    legacy = new DatabaseSync(path);
    // Schema shipped by the original journal before persistent sessions.
    legacy.exec(`CREATE TABLE operations (
      id TEXT PRIMARY KEY, dedupe TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
      op TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL
    ); PRAGMA user_version=1;`);
    const insert = legacy.prepare('INSERT INTO operations VALUES (?,?,?,?,?,?)');
    const dedupe = (request) =>
      createHash('sha256')
        .update('owner\0' + request)
        .digest('hex');
    insert.run('saved', dedupe('saved'), 'owner', 'click', 'COMPLETED', 1);
    insert.run('queued', dedupe('queued'), 'owner', 'type', 'QUEUED', 2);
    insert.run('read', dedupe('read'), 'owner', 'screenshot', 'RUNNING', 3);
    legacy.close();
    legacy = null;
    await chmod(path, 0o600);

    store = await openBrokerStore(dir);
    const states = Object.fromEntries(store.list().map(({ id, state }) => [id, state]));
    assert.deepEqual(states, { saved: 'COMPLETED', queued: 'OUTCOME_UNKNOWN', read: 'FAILED' });
    assert.throws(
      () => store.start('owner', 'queued', 'type'),
      (error) => error.details?.code === 'OPERATION_ALREADY_RECORDED',
    );
    const identity = store.resolveSession('fixture-credential', 'browser');
    assert.equal(identity.opened, 0);
    const newRead = store.start(identity.session, 'post-migration-read', 'screenshot');
    store.finish(newRead, 'COMPLETED');
    assert.equal(store.list().find(({ id }) => id === newRead).state, 'COMPLETED');
  } finally {
    legacy?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('schema 3 migration recovers only unambiguous completed ownership', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-v3-'));
  const path = join(dir, 'operations.sqlite');
  let legacy, store;
  try {
    legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE operations (
      id TEXT PRIMARY KEY, dedupe TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
      op TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL
    ); CREATE TABLE sessions (
      credential TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, client TEXT NOT NULL,
      opened INTEGER NOT NULL, environment TEXT NOT NULL DEFAULT ''
    ); PRAGMA user_version=3;`);
    const session = legacy.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)');
    const receipt = legacy.prepare('INSERT INTO operations VALUES (?,?,?,?,?,?)');
    for (const owner of [
      'confirmed',
      'interrupted',
      'ambiguous',
      'uncertain-reopen',
      'unbound',
      'pruned',
    ]) {
      session.run(owner, owner, owner, 1, owner === 'unbound' ? '' : 'browser');
      if (owner !== 'pruned')
        receipt.run(
          owner,
          owner,
          owner,
          'open',
          owner === 'interrupted' ? 'RUNNING' : 'COMPLETED',
          1,
        );
    }
    receipt.run('ambiguous-close', 'ambiguous-close', 'ambiguous', 'close', 'OUTCOME_UNKNOWN', 2);
    receipt.run('reopen', 'reopen', 'uncertain-reopen', 'open', 'OUTCOME_UNKNOWN', 2);
    legacy.close();
    legacy = null;
    await chmod(path, 0o600);
    store = await openBrokerStore(dir);
    assert.equal(store.returningSession('confirmed', 'browser')?.session, 'confirmed');
    for (const owner of ['interrupted', 'ambiguous', 'uncertain-reopen', 'unbound', 'pruned'])
      assert.equal(store.returningSession(owner, 'browser'), undefined);
    assert.equal(store.returningSession('unbound', ''), undefined);
    assert.equal(store.list().find(({ id }) => id === 'interrupted')?.state, 'OUTCOME_UNKNOWN');
  } finally {
    legacy?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('startup distinguishes the live broker lock from a busy operations journal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-start-lock-'));
  let store, journal;
  try {
    store = await openBrokerStore(dir);
    await assert.rejects(openBrokerStore(dir), BrokerAlreadyRunningError);
    store.close();
    store = null;
    journal = new DatabaseSync(join(dir, 'operations.sqlite'));
    journal.exec('BEGIN IMMEDIATE');
    await assert.rejects(
      openBrokerStore(dir),
      (error) => !(error instanceof BrokerAlreadyRunningError) && /locked/i.test(error.message),
    );
    journal.exec('ROLLBACK');
    store = await openBrokerStore(dir);
    assert.deepEqual(store.list(), []);
  } finally {
    journal?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('session markers and their operation receipts commit together', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-session-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    const { session } = store.resolveSession('fixture-session', 'browser');
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    diagnostic.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF opened ON sessions
      BEGIN SELECT RAISE(ABORT, 'fixture rejected marker change'); END;`);
    assert.throws(() => store.start(session, 'open', 'open', true), /fixture rejected/);
    assert.deepEqual(store.list(), []);

    diagnostic.exec('DROP TRIGGER fixture_failure');
    assert.throws(
      () =>
        store.start(session, 'open', 'open', true, () => {
          throw Error('fixture admission fence');
        }),
      /fixture admission fence/,
    );
    assert.deepEqual(store.list(), []);
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 0);
    const opened = store.start(session, 'open', 'open', true);
    diagnostic.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF verified_open ON sessions
      BEGIN SELECT RAISE(ABORT, 'fixture refused verification'); END;`);
    assert.throws(() => store.finish(opened, 'COMPLETED'), /fixture refused/);
    assert.equal(store.list().find(({ id }) => id === opened).state, 'RUNNING');
    assert.equal(store.returningSession('fixture-session', 'browser'), undefined);
    diagnostic.exec('DROP TRIGGER fixture_failure');
    store.finish(opened, 'COMPLETED');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 1);
    assert.equal(store.returningSession('fixture-session', 'browser')?.session, session);

    const closed = store.start(session, 'close', 'close');
    diagnostic.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF opened ON sessions
      BEGIN SELECT RAISE(ABORT, 'fixture rejected marker change'); END;`);
    assert.throws(() => store.finish(closed, 'COMPLETED', session), /fixture rejected/);
    assert.equal(store.list().find(({ id }) => id === closed).state, 'RUNNING');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 1);
    assert.equal(store.returningSession('fixture-session', 'browser')?.session, session);

    diagnostic.exec('DROP TRIGGER fixture_failure');
    store.finish(closed, 'COMPLETED', session);
    assert.equal(store.list().find(({ id }) => id === closed).state, 'COMPLETED');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 0);
    assert.equal(store.returningSession('fixture-session', 'browser'), undefined);
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('deferred receipts and session closures reconcile atomically after a write fault', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-reconcile-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    const first = store.resolveSession('first', 'browser').session;
    const second = store.resolveSession('second', 'browser').session;
    const openFirst = store.start(first, 'open-first', 'open', true);
    const openSecond = store.start(second, 'open-second', 'open', true);
    store.finish(openFirst, 'COMPLETED');
    store.finish(openSecond, 'COMPLETED');
    const click = store.start(first, 'click', 'click');
    const close = store.start(first, 'close', 'close');
    const receipts = new Map([
      [click, { state: 'OUTCOME_UNKNOWN' }],
      [close, { state: 'OUTCOME_UNKNOWN', sessionToClose: first }],
    ]);
    const closures = new Set([first, second]);
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    diagnostic.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF opened ON sessions
      WHEN old.credential='second' AND new.opened=0
      BEGIN SELECT RAISE(ABORT, 'fixture refused the last closure'); END;`);
    assert.throws(() => store.reconcile(receipts, closures), /fixture refused the last closure/);
    const states = () =>
      store
        .list()
        .filter(({ id }) => receipts.has(id))
        .map(({ state }) => state);
    assert.deepEqual(states(), ['RUNNING', 'RUNNING']);
    assert.equal(store.resolveSession('first', 'browser').opened, 1);
    assert.equal(store.resolveSession('second', 'browser').opened, 1);
    diagnostic.exec('DROP TRIGGER fixture_failure');
    store.reconcile(receipts, closures);
    assert.deepEqual(states(), ['OUTCOME_UNKNOWN', 'OUTCOME_UNKNOWN']);
    assert.equal(store.resolveSession('first', 'browser').opened, 0);
    assert.equal(store.resolveSession('second', 'browser').opened, 0);
    for (const [credential, session] of [
      ['first', first],
      ['second', second],
    ]) {
      const reopen = store.start(session, 'uncertain-reopen', 'open', true);
      store.finish(reopen, 'OUTCOME_UNKNOWN');
      assert.equal(store.returningSession(credential, 'browser'), undefined);
    }
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('kernel lock prevents a second broker and journal restart preserves uncertain effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-'));
  let first, second;
  try {
    first = await openBrokerStore(dir);
    await assert.rejects(openBrokerStore(dir), /already running/);
    const identity = first.resolveSession('synthetic-credential-hash', 'browser-a');
    assert.deepEqual(
      { ...first.resolveSession('synthetic-credential-hash', 'browser-a') },
      {
        ...identity,
        environment: 'browser-a',
      },
    );
    assert.throws(
      () => first.resolveSession('synthetic-credential-hash', 'browser-b'),
      /different browser/,
    );
    const uncertain = first.start('session', 'request', 'click');
    const diagnostic = JSON.parse(
      execFileSync(process.execPath, [resolve('scripts/operation-status.mjs'), uncertain], {
        env: { ...process.env, AGENTLANE_STATE_DIR: dir },
        encoding: 'utf8',
      }),
    );
    assert.equal(diagnostic.id, uncertain);
    assert.equal(diagnostic.state, 'RUNNING');
    const read = first.start('session', 'read', 'screenshot');
    const completed = first.start('session', 'completed', 'type');
    first.finish(completed, 'COMPLETED');
    await assert.rejects(async () => first.start('session', 'completed', 'type'), /not replayed/);
    first.close();
    first = null;
    second = await openBrokerStore(dir);
    const rows = second.list();
    assert.equal(rows.find((r) => r.id === uncertain).state, 'OUTCOME_UNKNOWN');
    assert.equal(rows.find((r) => r.id === read).state, 'FAILED');
    assert.equal(rows.find((r) => r.id === completed).state, 'COMPLETED');
    assert(!JSON.stringify(rows).includes('request'));
    assert(!JSON.stringify(rows).includes('dedupe'));
  } finally {
    first?.close();
    second?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('journal fails closed on unsafe paths and corruption', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-'));
  try {
    const outside = join(dir, 'outside');
    await writeFile(outside, 'must survive');
    await symlink(outside, join(dir, 'broker-lock.sqlite'));
    await assert.rejects(openBrokerStore(dir), /Unsafe/);
    assert.equal(await readFile(outside, 'utf8'), 'must survive');
    await rm(join(dir, 'broker-lock.sqlite'));
    await writeFile(join(dir, 'operations.sqlite'), 'broken', { mode: 0o600 });
    await assert.rejects(openBrokerStore(dir), /database|file/i);
    assert.equal(await readFile(join(dir, 'operations.sqlite'), 'utf8'), 'broken');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('returning-owner lookup requires an acknowledged open since the last close', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-returning-owner-'));
  const store = await openBrokerStore(dir);
  try {
    assert.equal(store.returningSession('unknown', 'browser'), undefined);
    const { session } = store.resolveSession('fixture-owner', 'browser');
    const first = store.start(session, 'open-1', 'open', true);
    assert.equal(store.returningSession('fixture-owner', 'browser'), undefined);
    store.finish(first, 'COMPLETED');
    assert.equal(store.returningSession('fixture-owner', 'browser').session, session);
    assert.equal(store.returningSession('fixture-owner', 'different-browser'), undefined);

    const closed = store.start(session, 'close-1', 'close');
    store.finish(closed, 'COMPLETED', session);
    const next = store.start(session, 'open-2', 'adopt', true);
    assert.equal(store.returningSession('fixture-owner', 'browser'), undefined);
    store.finish(next, 'COMPLETED');
    assert.equal(store.returningSession('fixture-owner', 'browser').session, session);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('verified recovery survives bounded receipt retention and broker restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-returning-retention-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    const owner = store.resolveSession('owner', 'browser');
    const opened = store.start(owner.session, 'open', 'open', true);
    store.finish(opened, 'COMPLETED');
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    diagnostic.prepare('UPDATE operations SET created=0 WHERE id=?').run(opened);
    diagnostic.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4095)
      INSERT INTO operations SELECT 'row-'||i, 'dedupe-'||i, 'neighbor', 'status', 'COMPLETED', i FROM indices`);
    const next = store.start('neighbor', 'new-status', 'status');
    store.finish(next, 'COMPLETED');
    assert.equal(store.list().length, 4096);
    assert(!store.list().some(({ id }) => id === opened));
    store.close();
    store = null;
    store = await openBrokerStore(dir);
    assert.equal(store.returningSession('owner', 'browser')?.session, owner.session);
    assert.equal(store.returningSession('owner', 'different-browser'), undefined);
    const close = store.start(owner.session, 'close', 'close');
    store.finish(close, 'COMPLETED', owner.session);
    const uncertain = store.start(owner.session, 'new-open', 'open', true);
    store.finish(uncertain, 'OUTCOME_UNKNOWN');
    assert.equal(store.returningSession('owner', 'browser'), undefined);
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a missing witness revokes reserved eligibility without marking the session reset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-store-witness-revocation-'));
  let store, observer;
  try {
    store = await openBrokerStore(dir);
    const { session } = store.resolveSession('owner', 'browser');
    store.finish(store.start(session, 'open', 'open', true), 'COMPLETED');
    const read = store.start(session, 'inspect', 'status');
    const completed = [[read, { state: 'COMPLETED' }]];
    observer = new DatabaseSync(join(dir, 'operations.sqlite'));
    observer.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF verified_open ON sessions
      WHEN NEW.verified_open=0 BEGIN SELECT RAISE(ABORT, 'fixture refused revocation'); END;`);
    assert.throws(() => store.reconcile(completed, [], [session]), /fixture refused/);
    assert.equal(store.list().find(({ id }) => id === read)?.state, 'RUNNING');
    assert.equal(store.returningSession('owner', 'browser')?.session, session);
    observer.exec('DROP TRIGGER fixture_failure');
    store.reconcile(completed, [], [session]);
    assert.equal(store.list().find(({ id }) => id === read)?.state, 'COMPLETED');
    assert.equal(store.returningSession('owner', 'browser'), undefined);
    assert.equal(store.resolveSession('owner', 'browser').opened, 1);
  } finally {
    observer?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('application reservations share admission, rollback, recovery and retention with their operation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-receipt-reserve-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    const first = 'a'.repeat(64);
    const second = 'b'.repeat(64);
    const reserve = (session, digest, fence, id = 'request') =>
      store.start(session, id, 'semanticAction', false, fence, digest);
    const occupied = (error) =>
      error.details?.code === 'RECEIPT_CONFLICT' &&
      error.details.retrySafe === false &&
      error.details.mayHaveExecuted === false &&
      !JSON.stringify(error.details).includes(first);
    for (const bad of [null, '', 0, 'raw-key', 'g'.repeat(64), [first]])
      assert.throws(() => reserve('one', bad), /Invalid receipt reservation/);
    assert.throws(
      () => store.start('one', 'review', 'semanticReview', false, undefined, first),
      /Invalid receipt reservation/,
    );
    assert.throws(
      () =>
        reserve('one', first, () => {
          throw Error('paused');
        }),
      /paused/,
    );
    const count = () => diagnostic.prepare('SELECT COUNT(*) n FROM receipt_intents').get().n;
    assert.equal(count(), 0);
    assert.deepEqual(store.list(), []);
    const held = reserve('one', first);
    assert.throws(
      () => reserve('one', second),
      (error) => error.details?.code === 'OPERATION_ALREADY_RECORDED',
    );
    assert.throws(() => reserve('two', first), occupied);
    // Make the held operation oldest and leave the sibling newer than the
    // filler rows, so the next two evictions must preserve that sibling.
    diagnostic.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4092)
      INSERT INTO operations SELECT 'row-'||i, 'dedupe-'||i, 'neighbor', 'status', 'COMPLETED', i FROM indices`);
    const sibling = reserve('two', second);
    store.finish(sibling, 'COMPLETED');
    assert.throws(() => reserve('three', second), occupied);
    assert(!JSON.stringify(store.list()).includes(first));
    store.close();
    store = undefined;
    store = await openBrokerStore(dir);
    assert.equal(store.list().find((row) => row.id === held).state, 'OUTCOME_UNKNOWN');
    assert.throws(() => reserve('three', first), occupied);
    assert.throws(() => reserve('three', second), occupied);
    for (const [state, digest] of [
      ['FAILED', 'c'.repeat(64)],
      ['CANCELLED', 'd'.repeat(64)],
    ]) {
      store.finish(reserve(state, digest), state);
      assert.throws(() => reserve('three', digest), occupied);
    }
    assert.equal(count(), 4);
    assert.throws(() => reserve('three', first), occupied);
    assert.throws(
      () =>
        reserve('three', 'e'.repeat(64), () => {
          throw Error('paused after pruning');
        }),
      /paused after pruning/,
    );
    assert.equal(count(), 4);
    assert.throws(() => reserve('three', first), occupied);
    store.finish(store.start('neighbor', 'fresh-status', 'status'), 'COMPLETED');
    assert.equal(store.list().length, 4096);
    assert.equal(count(), 3);
    assert(!store.list().some((row) => row.id === held));
    store.finish(reserve('three', first), 'COMPLETED');
    assert.equal(count(), 4);
    assert.throws(() => reserve('four', second), occupied);
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('journal rollover preserves recent reservations after wall clock rollback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-clock-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    const active = store.start('peer', 'running', 'click');
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    // Older rows have later timestamps after a clock correction.
    diagnostic
      .prepare(
        `WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4094)
      INSERT INTO operations SELECT 'row-'||i, 'dedupe-'||i, 'neighbor', 'status', 'COMPLETED', ? FROM indices`,
      )
      .run(Date.now() + 60000);
    const intent = 'd'.repeat(64);
    const recent = store.start('writer', 'mutation', 'semanticAction', false, undefined, intent);
    store.finish(recent, 'OUTCOME_UNKNOWN');
    store.finish(store.start('observer', 'poll', 'status'), 'COMPLETED');
    assert.throws(
      () => store.start('writer', 'mutation', 'semanticAction'),
      (error) => error.details?.code === 'OPERATION_ALREADY_RECORDED',
    );
    assert.throws(
      () => store.start('other', 'retry', 'semanticAction', false, undefined, intent),
      (error) => error.details?.code === 'RECEIPT_CONFLICT',
    );
    const rows = store.list();
    assert.equal(rows.length, 4096);
    assert.equal(rows.find((row) => row.id === active)?.state, 'RUNNING');
    assert.equal(rows.find((row) => row.id === recent)?.state, 'OUTCOME_UNKNOWN');
    assert(!rows.some((row) => row.id === 'row-1'));
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('journal refuses overflow when every entry is still in flight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-active-'));
  let store, diagnostic;
  try {
    store = await openBrokerStore(dir);
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    diagnostic.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4096)
      INSERT INTO operations SELECT 'row-'||i, 'dedupe-'||i, 'neighbor', 'click', 'RUNNING', i FROM indices`);
    assert.throws(
      () => store.start('observer', 'poll', 'status'),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details.mayHaveExecuted === false,
    );
    assert.equal(store.list().length, 4096);
    store.finish('row-2', 'COMPLETED');
    store.finish(store.start('observer', 'poll', 'status'), 'COMPLETED');
    const rows = store.list();
    assert.equal(rows.length, 4096);
    assert.equal(rows[0].id, 'row-1');
    assert(!rows.some((row) => row.id === 'row-2'));
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('delayed acknowledgements cannot settle recovered or re-admitted application attempts after journal eviction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-stale-ack-'));
  let store, diagnostic;
  try {
    const intent = 'a'.repeat(64);
    store = await openBrokerStore(dir);
    const first = store.start('owner', 'request', 'semanticAction', false, undefined, intent);
    store.close();
    store = await openBrokerStore(dir);
    assert.equal(store.list().find((row) => row.id === first).state, 'OUTCOME_UNKNOWN');
    store.finish(first, 'COMPLETED');
    assert.equal(store.list().find((row) => row.id === first).state, 'OUTCOME_UNKNOWN');
    assert.throws(
      () => store.start('peer', 'request', 'semanticAction', false, undefined, intent),
      (error) => error.details?.code === 'RECEIPT_CONFLICT',
    );
    diagnostic = new DatabaseSync(join(dir, 'operations.sqlite'));
    diagnostic.exec(`WITH RECURSIVE indices(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM indices WHERE i<4095)
      INSERT INTO operations SELECT 'filler-'||i, 'dedupe-'||i, 'neighbor', 'status', 'COMPLETED', i FROM indices`);
    store.finish(store.start('neighbor', 'rollover', 'status'), 'COMPLETED');
    assert(!store.list().some((row) => row.id === first));
    // The bounded dedupe window has retired the original reservation. Admission
    // now represents a distinct attempt even with the same caller request ID.
    const replacement = store.start('owner', 'request', 'semanticAction', false, undefined, intent);
    assert.notEqual(replacement, first);
    for (const state of ['COMPLETED', 'FAILED', 'CANCELLED', 'OUTCOME_UNKNOWN']) {
      store.finish(first, state);
      assert.equal(store.list().find((row) => row.id === replacement).state, 'RUNNING');
    }
    store.finish(replacement, 'CANCELLED');
    store.finish(replacement, 'COMPLETED');
    store.reconcile([[first, { state: 'COMPLETED' }]], []);
    assert.equal(store.list().find((row) => row.id === replacement).state, 'CANCELLED');
    assert.throws(
      () => store.start('third', 'request', 'semanticAction', false, undefined, intent),
      (error) => error.details?.code === 'RECEIPT_CONFLICT',
    );
    store.close();
    store = await openBrokerStore(dir);
    assert.equal(store.list().find((row) => row.id === replacement).state, 'CANCELLED');
  } finally {
    diagnostic?.close();
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
