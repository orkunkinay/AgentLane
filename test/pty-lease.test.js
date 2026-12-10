import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attentionControl } from '../src/attention-control.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { createPtyLease, destroyPtyLease, recoverPtyLease } from '../src/pty-lease.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'al-pty-lease-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'grant');
  const attention = new AttentionFirewall('terminal', { directory: root });
  const pauseAndResume = () => {
    attentionControl('pause', root);
    attentionControl('resume', root);
  };
  const pty = {
    attention,
    image: 'fixture-image',
    socketPath: '/fixture/docker.sock',
    async open() {
      this.session = { id: 'a'.repeat(64) };
    },
    async close() {
      this.session = null;
    },
    detach() {
      this.session = null;
    },
  };
  return { path, pty, pauseAndResume };
}

test('pause after startup frees the exact unpublished PTY lease for a fresh attempt', async (t) => {
  const { path, pty, pauseAndResume } = await fixture(t);
  const open = pty.open;
  pty.open = async () => {
    await open.call(pty);
    pauseAndResume();
  };
  await assert.rejects(
    createPtyLease(path, pty),
    (error) => error.details?.code === 'OPERATION_CANCELLED',
  );
  assert.equal(pty.session, null);
  await assert.rejects(stat(path), { code: 'ENOENT' });
  pty.open = open;
  await createPtyLease(path, pty);
  await assert.rejects(createPtyLease(path, pty), { code: 'EEXIST' });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const grant = db.prepare('SELECT id FROM pty_grant').get();
    assert.equal(grant.id, 'a'.repeat(64));
  } finally {
    db.close();
  }
});

test('the PTY lease refuses a replaced path and preserves the replacement', async (t) => {
  const { path, pty } = await fixture(t);
  pty.open = async () => {
    await rename(path, path + '.old');
    await writeFile(path, 'replacement', { mode: 0o600, flag: 'wx' });
  };
  await assert.rejects(createPtyLease(path, pty), /reservation changed/);
  assert.equal(await readFile(path, 'utf8'), 'replacement');
});

test('uncertain PTY cleanup retains the reservation and blocks a repeated launch', async (t) => {
  const { path, pty, pauseAndResume } = await fixture(t);
  pty.open = async () => pauseAndResume();
  pty.close = async () => {
    throw Error('fixture cleanup unavailable');
  };
  await assert.rejects(createPtyLease(path, pty), /cleanup unavailable/);
  assert.equal((await stat(path)).isFile(), true);
  await assert.rejects(createPtyLease(path, pty), { code: 'EEXIST' });
});

test('abandoned PTY cleanup verifies its lease label and reconciles a lost deletion acknowledgement', async (t) => {
  const { path, pty } = await fixture(t);
  let tag,
    witness,
    deleteCalls = 0;
  const id = 'a'.repeat(64);
  pty.open = async (_, { lease }) => {
    tag = lease;
    throw Error('fixture launch interrupted');
  };
  pty.close = async () => {
    throw Error('fixture cleanup unavailable');
  };
  await assert.rejects(createPtyLease(path, pty), /cleanup unavailable/);
  await assert.rejects(recoverPtyLease(path, pty), /not published/);
  const missing = Object.assign(Error('fixture container absent'), { stderr: 'No such object' });
  let expectedReference = 'agentlane-' + tag;
  pty.engine = {
    control: async (command) => {
      if (command[0] === 'inspect') {
        assert.equal(command.at(-1), expectedReference);
        if (!witness) throw missing;
        return { stdout: witness };
      }
      assert.deepEqual(command, ['rm', '--force', '--volumes', id]);
      deleteCalls++;
      throw Error('fixture deletion acknowledgement lost');
    },
  };

  await assert.rejects(destroyPtyLease(path, pty), /creation is unconfirmed/);
  witness = id + ' ' + pty.image + ' another-tag true';
  await assert.rejects(destroyPtyLease(path, pty), /does not match/);
  assert.equal(deleteCalls, 0);
  witness = id + ' ' + pty.image + ' ' + tag + ' true';
  await assert.rejects(destroyPtyLease(path, pty), /acknowledgement lost/);
  assert.equal(deleteCalls, 1);
  expectedReference = id;
  witness = undefined;
  await destroyPtyLease(path, pty);
  assert.equal(deleteCalls, 1);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('an acknowledged PTY container that has expired releases only its own reservation', async (t) => {
  const { path, pty } = await fixture(t);
  const id = 'a'.repeat(64);
  pty.open = async (_, { onCreated }) => {
    onCreated(id);
    throw Error('fixture startup interrupted');
  };
  pty.close = async () => {
    throw Error('fixture cleanup unavailable');
  };
  await assert.rejects(createPtyLease(path, pty), /cleanup unavailable/);
  pty.engine = {
    control: async (command) => {
      assert.equal(command[0], 'inspect');
      assert.equal(command.at(-1), id);
      throw Object.assign(Error('fixture container absent'), { stderr: 'No such object' });
    },
  };
  await destroyPtyLease(path, pty);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});
