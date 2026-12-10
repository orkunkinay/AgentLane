import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attentionControl } from '../src/attention-control.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { ContainerPty } from '../src/container-pty.js';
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
    async open(_, { onSubmitting, onCreated } = {}) {
      onSubmitting?.();
      this.session = { id: 'a'.repeat(64) };
      onCreated?.(this.session.id);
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
    pty.session = { id: 'a'.repeat(64) };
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
  pty.open = async (_, { lease, onSubmitting }) => {
    onSubmitting();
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
  pty.open = async (_, { onSubmitting, onCreated }) => {
    onSubmitting();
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

test('a leased PTY keeps its preparation if Docker does not acknowledge create and inspect finds nothing', async (t) => {
  const { path, pty: environment } = await fixture(t);
  const calls = [];
  const engine = {
    control: async ([command]) => {
      calls.push(command);
      if (command === 'create') throw Error('fixture lost create acknowledgement');
      assert.equal(command, 'inspect');
      throw Object.assign(Error('fixture container absent'), { stderr: 'No such object' });
    },
  };
  const pty = new ContainerPty(engine, environment.socketPath, environment.image);
  pty.attention = environment.attention;
  await assert.rejects(createPtyLease(path, pty), /cleanup uncertain/);
  assert((await stat(path)).isFile());
  await assert.rejects(destroyPtyLease(path, pty), /creation is unconfirmed/);
  assert.equal(calls.filter((command) => command === 'create').length, 1);
});

test('cleanup releases a reservation that never began submission without consulting the engine', async (t) => {
  const { path, pty } = await fixture(t);
  pty.open = async () => {
    throw Error('fixture creator interrupted before submission');
  };
  pty.close = async () => {
    throw Error('fixture lost the creator before releasing the file');
  };
  await assert.rejects(createPtyLease(path, pty), /lost the creator/);
  pty.engine = { control: async () => assert.fail('No container was submitted.') };
  await destroyPtyLease(path, pty);
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('an older preparation without a submission witness still needs confirmation', async (t) => {
  const { path, pty } = await fixture(t);
  const db = new DatabaseSync(path);
  try {
    db.exec(
      'CREATE TABLE pty_preparation(tag TEXT, image TEXT, socket TEXT, id TEXT, cleanup_count INTEGER)',
    );
    db.prepare('INSERT INTO pty_preparation VALUES(?,?,?,NULL,0)').run(
      '82e7ad1c-3436-4f62-8f72-112cf9ba2d34',
      pty.image,
      pty.socketPath,
    );
  } finally {
    db.close();
  }
  await chmod(path, 0o600);
  pty.engine = {
    control: async ([command]) => {
      assert.equal(command, 'inspect');
      throw Object.assign(Error('fixture container absent'), { stderr: 'No such object' });
    },
  };
  await assert.rejects(destroyPtyLease(path, pty), /creation is unconfirmed/);
  assert((await stat(path)).isFile());
});
