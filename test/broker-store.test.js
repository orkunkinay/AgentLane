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
    store.finish(opened, 'COMPLETED');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 1);

    const closed = store.start(session, 'close', 'close');
    diagnostic.exec(`CREATE TRIGGER fixture_failure BEFORE UPDATE OF opened ON sessions
      BEGIN SELECT RAISE(ABORT, 'fixture rejected marker change'); END;`);
    assert.throws(() => store.finish(closed, 'COMPLETED', session), /fixture rejected/);
    assert.equal(store.list().find(({ id }) => id === closed).state, 'RUNNING');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 1);

    diagnostic.exec('DROP TRIGGER fixture_failure');
    store.finish(closed, 'COMPLETED', session);
    assert.equal(store.list().find(({ id }) => id === closed).state, 'COMPLETED');
    assert.equal(store.resolveSession('fixture-session', 'browser').opened, 0);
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
