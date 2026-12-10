import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { openBrokerStore } from '../src/broker-store.js';

const doctor = (directory) =>
  promisify(execFile)(process.execPath, [resolve('scripts/doctor.mjs'), '--browser-journal'], {
    env: { ...process.env, AGENTLANE_STATE_DIR: directory },
    timeout: 4000,
  });

test('journal doctor distinguishes missing, read-only, unsafe, and damaged storage', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-journal-doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'state');
  const file = join(directory, 'operations.sqlite');
  const missing = await doctor(directory);
  assert.match(missing.stdout, /state directory: missing/);
  assert.doesNotMatch(missing.stdout, /native host manifest/);
  assert.deepEqual(await readdir(root), []);

  await mkdir(directory, { mode: 0o500 });
  try {
    await assert.rejects(doctor(directory), {
      code: 1,
      stdout: /state directory: storage is read-only/,
    });
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await chmod(directory, 0o700);
  }

  const outside = join(root, 'unrelated');
  await writeFile(outside, 'synthetic-private-data', { mode: 0o600 });
  await symlink(outside, file);
  await assert.rejects(doctor(directory), {
    code: 1,
    stdout: /operations journal: unexpected type/,
  });
  await rm(file);
  await writeFile(file, 'synthetic-corruption', { mode: 0o400 });
  await assert.rejects(doctor(directory), {
    code: 1,
    stdout: /operations journal: storage is read-only/,
  });
  await chmod(file, 0o600);
  const damaged = await doctor(directory).catch((error) => error);
  assert.equal(damaged.code, 1);
  assert.match(damaged.stdout, /operations journal: damaged SQLite contents/);
  assert.doesNotMatch(damaged.stdout, /synthetic|unrelated/);
  assert.equal(await readFile(file, 'utf8'), 'synthetic-corruption');
  assert.deepEqual(await readdir(directory), ['operations.sqlite']);
});

test('journal doctor leaves live, damaged and WAL database files unchanged', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'al-journal-readonly-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'operations.sqlite');
  const store = await openBrokerStore(directory);
  try {
    store.start('fixture-session', 'fixture-command', 'click');
    const before = await readFile(file);
    const discovered = await doctor(directory);
    assert.match(discovered.stdout, /operations journal: read-only SQLite check passed/);
    assert.doesNotMatch(discovered.stdout, /fixture-session|fixture-command/);
    assert.deepEqual(await readFile(file), before);
    assert.equal(store.list()[0].state, 'RUNNING');

    const txn = new DatabaseSync(file);
    try {
      txn.exec("BEGIN IMMEDIATE; UPDATE operations SET state='FAILED'");
      const active = await doctor(directory);
      assert.match(active.stdout, /operations journal: inspection deferred/);
      assert((await readdir(directory)).includes('operations.sqlite-journal'));
      txn.exec('ROLLBACK');
    } finally {
      txn.close();
    }
    assert.equal(store.list()[0].state, 'RUNNING');
  } finally {
    store.close();
  }

  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version=99');
  db.close();
  await assert.rejects(doctor(directory), { code: 1, stdout: /operations journal: unsupported/ });
  const healthyLength = (await stat(file)).size;
  assert(healthyLength > 512);
  const bytes = await readFile(file);
  await writeFile(file, bytes.subarray(0, 512));
  await assert.rejects(doctor(directory), { code: 1, stdout: /operations journal: damaged/ });
  assert.deepEqual(await readFile(file), bytes.subarray(0, 512));

  await rm(file);
  const wal = new DatabaseSync(file);
  wal.exec('PRAGMA journal_mode=WAL; CREATE TABLE probe (id INTEGER)');
  wal.close();
  await chmod(file, 0o600);
  const before = await readdir(directory);
  assert(!before.includes('operations.sqlite-shm'));
  assert.match((await doctor(directory)).stdout, /operations journal: inspection deferred/);
  assert.deepEqual(await readdir(directory), before);
});
