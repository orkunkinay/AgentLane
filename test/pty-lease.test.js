import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attentionControl } from '../src/attention-control.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { createPtyLease } from '../src/pty-lease.js';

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
