import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'operation-diagnostic-'));
  const path = join(directory, 'operations.sqlite');
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec('CREATE TABLE operations(id TEXT PRIMARY KEY, op TEXT, state TEXT, created INTEGER)');
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const run = (...args) => {
    const child = spawnSync(
      process.execPath,
      ['--no-warnings', resolve('scripts/operation-status.mjs'), ...args],
      {
        env: { ...process.env, AGENTLANE_STATE_DIR: directory },
        encoding: 'utf8',
        timeout: 15000,
      },
    );
    assert.ifError(child.error);
    assert.equal(child.signal, null);
    return child;
  };
  return { directory, path, db, run };
}

test('journal diagnostic reports retained acknowledgements without claiming website success or changing state', (t) => {
  const { directory, path, db, run } = fixture(t);
  const insert = db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?)');
  for (const state of ['RUNNING', 'COMPLETED', 'OUTCOME_UNKNOWN', 'FAILED', 'CANCELLED']) {
    const id = randomUUID();
    insert.run(id, 'semanticAction', state, 1);
    const before = readFileSync(path);
    const files = readdirSync(directory);
    const result = run(id);
    assert.equal(result.status, 0, result.stderr);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.id, id);
    assert.equal(reply.state, state);
    assert.match(reply.note, /not website-effect confirmation/);
    assert.match(reply.note, /Never replay an unknown mutation automatically/);
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(readdirSync(directory), files);
  }
  const missing = run(randomUUID());
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /No conclusion about website effect/);
});

test('invalid invocations and an exclusively locked journal cannot produce a successful diagnostic', (t) => {
  const { path, db, run } = fixture(t);
  const id = randomUUID();
  db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?)').run(id, 'click', 'RUNNING', 1);
  const before = readFileSync(path);
  for (const args of [[], ['--help'], [id, '--json'], ['not-an-operation']]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
  }
  db.exec('BEGIN EXCLUSIVE');
  try {
    const locked = run(id);
    assert.equal(locked.status, 1);
    assert.equal(locked.stdout, '');
  } finally {
    db.exec('ROLLBACK');
  }
  assert.deepEqual(readFileSync(path), before);
  assert.equal(JSON.parse(run(id).stdout).state, 'RUNNING');
});
