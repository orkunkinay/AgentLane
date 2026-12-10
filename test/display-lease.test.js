import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attachDisplay, destroyDisplay, issueDisplay } from '../src/display-lease.js';

const image = 'fixture-display';
const socket = '/fixture/engine.sock';
const id = 'b'.repeat(64);
const tag = 'c85e8467-1fda-4ca9-a2cf-32a072979f66';

async function leasePath(t) {
  const directory = await mkdtemp(join(tmpdir(), 'al-display-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'lease');
}

test('a published display lease from the original schema still grants exclusive exact access', async (t) => {
  const path = await leasePath(t);
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE grant_record(id TEXT, tag TEXT, image TEXT, socket TEXT)');
    db.prepare('INSERT INTO grant_record VALUES(?,?,?,?)').run(id, tag, image, socket);
  } finally {
    db.close();
  }
  await chmod(path, 0o600);
  const engine = {
    control: async (args) => {
      assert.equal(args[0], 'inspect');
      assert.match(args.at(-2), /org\.agentlane\.lease/);
      assert.equal(args.at(-1), id);
      return { stdout: [id, image, tag, 'true', 'true'].join(' ') };
    },
  };
  const first = { image, engine };
  const lock = await attachDisplay(path, first, socket);
  try {
    assert.equal(first.name, id);
    assert.equal(first.paused, true);
    assert.equal(first.frame, null);
    await assert.rejects(attachDisplay(path, { image, engine }, socket), /database is locked/);
  } finally {
    lock.close();
  }
});

test('an unacknowledged display run preserves the lease until its container can be verified', async (t) => {
  const path = await leasePath(t);
  const calls = [];
  const engine = {
    control: async ([command]) => {
      calls.push(command);
      if (command === 'run') throw Error('fixture run acknowledgement lost');
      assert.equal(command, 'inspect');
      throw Object.assign(Error('fixture container absent'), { stderr: 'No such object' });
    },
  };
  await assert.rejects(issueDisplay(path, engine, image, socket), /container absent/);
  assert((await stat(path)).isFile());
  await assert.rejects(attachDisplay(path, { image, engine }, socket), /was not published/);
  await assert.rejects(destroyDisplay(path, engine, image, socket), /creation is unconfirmed/);
  assert.deepEqual(calls, ['run', 'inspect', 'inspect', 'inspect']);
});
