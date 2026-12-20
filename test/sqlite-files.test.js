import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { privateSQLiteFiles, ensurePrivateSQLiteFiles } from '../src/platform/sqlite-files.js';
import { openBrokerStore } from '../src/broker-store.js';
import { ControlRegistry } from '../src/control-registry.js';
import { Workspace } from '../src/workspace.js';
import { attentionControl } from '../src/attention-control.js';
import { lockContainerLease } from '../src/container-lease.js';
import { Fleet } from '../src/platform/fleet.js';
import { serveGateway } from '../src/platform/private-egress.js';

function temp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'al-database-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const privateFile = (name, text = 'fixture') =>
  writeFileSync(name, text, { flag: 'wx', mode: 0o600 });

for (const suffix of ['', '-journal', '-wal', '-shm']) {
  test(
    'private storage refuses linked, shared and non-file ' +
      (suffix || 'main') +
      ' paths without repair',
    (t) => {
      const root = temp(t),
        original = join(root, 'original'),
        db = join(root, 'store'),
        target = db + suffix;
      privateFile(original);
      if (suffix) privateFile(db);
      for (const build of [
        () => linkSync(original, target),
        () => symlinkSync(original, target),
        () => mkdirSync(target, { mode: 0o700 }),
        () => {
          privateFile(target);
          chmodSync(target, 0o640);
        },
      ]) {
        build();
        const stat = lstatSync(target);
        assert.equal(privateSQLiteFiles(db), false);
        assert.equal(ensurePrivateSQLiteFiles(db), false);
        assert.equal(lstatSync(target).mode, stat.mode);
        assert.equal(readFileSync(original, 'utf8'), 'fixture');
        rmSync(target, { recursive: true });
      }
      if (!suffix) assert(ensurePrivateSQLiteFiles(db));
      assert(privateSQLiteFiles(db));
      assert.equal(lstatSync(db).mode & 0o077, 0);
    },
  );
}

test('orphaned recovery files prevent automatic initialization', (t) => {
  const root = temp(t),
    path = join(root, 'missing');
  for (const suffix of ['-journal', '-shm', '-wal']) {
    privateFile(path + suffix);
    assert.equal(ensurePrivateSQLiteFiles(path), false);
    assert(!existsSync(path));
    assert.equal(readFileSync(path + suffix, 'utf8'), 'fixture');
    rmSync(path + suffix);
  }
});
test('the broker and operation diagnostic both refuse an unsafe stopped journal', async (t) => {
  const directory = temp(t),
    path = join(directory, 'operations.sqlite');
  (await openBrokerStore(directory)).close();
  const original = readFileSync(path);
  privateFile(path + '-wal');
  chmodSync(path + '-wal', 0o644);
  await assert.rejects(openBrokerStore(directory), /Unsafe broker database/);
  const result = spawnSync(process.execPath, ['scripts/operation-status.mjs', randomUUID()], {
    timeout: 15000,
    encoding: 'utf8',
    env: { ...process.env, AGENTLANE_STATE_DIR: directory },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Unsafe journal/);
  assert.deepEqual(readFileSync(path), original);
  assert.equal(readFileSync(path + '-wal', 'utf8'), 'fixture');
  rmSync(path + '-wal');
  const copy = join(directory, 'other-name');
  linkSync(path, copy);
  await assert.rejects(openBrokerStore(directory), /Unsafe broker database/);
  assert.deepEqual(readFileSync(copy), original);
});
test('a private queue or control directory cannot make broad restored files acceptable', (t) => {
  const directory = temp(t),
    grant = 'a'.repeat(64);
  const queue = join(directory, 'queue'),
    control = join(directory, 'control'),
    workspace = join(directory, 'workspace');
  Fleet.init(queue, 'tenant', grant).close();
  new ControlRegistry(control, true).close();
  const file = join(directory, 'document.txt');
  privateFile(file);
  new Workspace(workspace, [file]).close();
  for (const [path, open, expected] of [
    [
      join(queue, 'fleet.sqlite'),
      () => new Fleet(queue, 'tenant', grant),
      { code: 'PRIVATE_PATH_REQUIRED' },
    ],
    [
      join(control, 'control.sqlite'),
      () => new ControlRegistry(control),
      /Unsafe control registry/,
    ],
    [
      join(workspace, 'workspace.sqlite'),
      () => new Workspace(workspace),
      /Expected a workspace database/,
    ],
  ]) {
    const original = readFileSync(path);
    chmodSync(path, 0o640);
    assert.throws(open, expected);
    chmodSync(path, 0o600);
    privateFile(path + '-journal');
    chmodSync(path + '-journal', 0o644);
    assert.throws(open, expected);
    assert.deepEqual(readFileSync(path), original);
    assert.equal(readFileSync(path + '-journal', 'utf8'), 'fixture');
    rmSync(path + '-journal');
    open().close();
  }
});
test('operator pause remains available when an unsafe recovery file prevents resume', (t) => {
  const directory = temp(t);
  const sidecar = join(directory, 'attention-control.sqlite-journal');
  privateFile(sidecar);
  assert.equal(attentionControl('pause', directory), true);
  assert.throws(() => attentionControl('resume', directory), /Unsafe attention control lock/);
  assert.equal(attentionControl('status', directory), true);
  assert.equal(readFileSync(sidecar, 'utf8'), 'fixture');
});
test('lease locks and the private gateway leave rejected stores untouched', async (t) => {
  const directory = temp(t),
    lease = join(directory, 'lease'),
    other = join(directory, 'other');
  privateFile(lease);
  privateFile(other);
  linkSync(other, lease + '-shm');
  assert.throws(() => lockContainerLease(lease, false), /private operator-owned/);
  symlinkSync(other, join(directory, 'listener.lock-wal'));
  await assert.rejects(
    serveGateway(
      {
        tenant: 'fixture',
        origin: 'https://gateway.agentlane-fixture.org',
        directory: '/state/fleet',
        paths: ['/'],
        capacity: 1,
        proxy: 'http://127.0.0.1:8080',
      },
      directory,
    ),
    /Private egress unavailable/,
  );
  assert.equal(readFileSync(other, 'utf8'), 'fixture');
  assert(!existsSync(join(directory, 'listener.lock')));
});
