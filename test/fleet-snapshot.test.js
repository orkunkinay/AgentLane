import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  rmSync,
  realpathSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { openFleet, validateConfig } from '../src/platform/worker.js';
import { fleetSnapshot } from '../scripts/fleet-snapshot.mjs';
function setup(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'fleet-snapshot-'));
  const queue = join(root, 'queue'),
    configPath = join(root, 'config.json'),
    snapshot = join(root, 'snapshot');
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: queue,
    capacity: 1,
    paths: ['/'],
  });
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  let fleet = openFleet(config, { init: true });
  t.after(() => {
    try {
      fleet?.close();
    } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    queue,
    configPath,
    snapshot,
    config,
    get fleet() {
      return fleet;
    },
    close() {
      fleet.close();
      fleet = null;
    },
  };
}
function backup(f) {
  return fleetSnapshot({
    action: 'backup',
    configPath: f.configPath,
    source: f.queue,
    target: f.snapshot,
    stopped: true,
  });
}
function restore(f, digest) {
  return fleetSnapshot({
    action: 'restore',
    configPath: f.configPath,
    source: f.snapshot,
    target: f.queue,
    expectedDigest: digest,
    stopped: true,
  });
}
test('offline snapshot restores paused state, unknown attempts and duplicate suppression at the original configured path', (t) => {
  const f = setup(t);
  f.fleet.submit({ id: 'done', payload: { private: 'PRIVATE FIXTURE' } });
  let lease = f.fleet.claim({ workerId: 'w' });
  f.fleet.dispatched(lease);
  f.fleet.finish(lease, 'succeeded', { private: 'PRIVATE RESULT' });
  f.fleet.submit({ id: 'unknown', payload: { private: 'review' } });
  lease = f.fleet.claim({ workerId: 'w' });
  f.fleet.dispatched(lease);
  f.fleet.finish(lease, 'unknown');
  f.fleet.control('pause');
  f.close();
  const result = backup(f);
  assert.equal(result.paused, true);
  assert.match(result.manifestSha256, /^[a-f0-9]{64}$/);
  assert.throws(() => backup(f));
  renameSync(f.queue, join(f.root, 'old'));
  restore(f, result.manifestSha256);
  const restored = openFleet(f.config);
  try {
    assert.equal(restored.stats().paused, true);
    assert.equal(restored.status('unknown').attempt, lease.attempt);
    assert.equal(restored.status('unknown').state, 'unknown');
    assert.equal(restored.claim({ workerId: 'blocked' }), null);
    assert.equal(
      restored.status('done', { includePrivate: true }).result.private,
      'PRIVATE RESULT',
    );
    assert.equal(
      restored.submit({ id: 'done', payload: { private: 'PRIVATE FIXTURE' } }).state,
      'succeeded',
    );
  } finally {
    restored.close();
  }
});
test('active grants, executing leases and missing stopped acknowledgement are refused', (t) => {
  const f = setup(t);
  assert.throws(() => backup(f));
  assert.throws(() =>
    fleetSnapshot({
      action: 'backup',
      configPath: f.configPath,
      source: f.queue,
      target: join(f.root, 'other'),
    }),
  );
  f.fleet.control('pause');
  f.fleet.db.exec('UPDATE grant_record SET paused=0');
  f.fleet.submit({ id: 'running', payload: {} });
  f.fleet.claim({ workerId: 'w' });
  f.fleet.db.exec('UPDATE grant_record SET paused=1');
  f.close();
  assert.throws(() =>
    fleetSnapshot({
      action: 'backup',
      configPath: f.configPath,
      source: f.queue,
      target: join(f.root, 'running-backup'),
      stopped: true,
    }),
  );
});
test('expected digest, corruption and unsafe links fail closed without replacing destinations', (t) => {
  const f = setup(t);
  f.fleet.control('pause');
  f.close();
  const result = backup(f);
  renameSync(f.queue, join(f.root, 'old'));
  assert.throws(() => restore(f, '0'.repeat(64)));
  rmSync(f.queue, { recursive: true });
  const db = join(f.snapshot, 'fleet.sqlite'),
    original = readFileSync(db);
  writeFileSync(db, Buffer.concat([original, Buffer.from('corrupt')]));
  assert.throws(() => restore(f, result.manifestSha256));
  rmSync(f.queue, { recursive: true });
  writeFileSync(db, original);
  const alias = join(f.root, 'alias');
  linkSync(db, alias);
  assert.throws(() => restore(f, result.manifestSha256));
  unlinkSync(alias);
  rmSync(f.queue, { recursive: true });
  const linked = join(f.root, 'linked');
  symlinkSync(f.snapshot, linked);
  assert.throws(() =>
    fleetSnapshot({
      action: 'restore',
      configPath: f.configPath,
      source: linked,
      target: f.queue,
      expectedDigest: result.manifestSha256,
      stopped: true,
    }),
  );
  mkdirSync(f.queue, { mode: 0o700 });
  writeFileSync(join(f.queue, 'keep'), 'unchanged');
  assert.throws(() => restore(f, result.manifestSha256));
  assert.equal(readFileSync(join(f.queue, 'keep'), 'utf8'), 'unchanged');
});
test('CLI logs only bounded metadata and fixed failure codes', (t) => {
  // Node 22 can append its own SQLite diagnostic to either invocation.
  // Keep warnings enabled and reject any other text, including extra JSON.
  const diagnostic = (child) =>
    `(node:${child.pid}) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n` +
    '(Use `node --trace-warnings ...` to show where the warning was created)\n';
  function applicationError(child) {
    return child.stderr.replace(diagnostic(child), '');
  }
  const f = setup(t);
  f.fleet.submit({ id: 'sensitive', payload: { secret: 'PRIVATE CLI SENTINEL' } });
  f.fleet.control('pause');
  f.close();
  const result = spawnSync(
    process.execPath,
    ['scripts/fleet-snapshot.mjs', 'backup', f.configPath, f.queue, f.snapshot, '--stopped'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert(!result.stdout.includes('PRIVATE'));
  assert.equal(applicationError(result), '');
  assert.equal(JSON.parse(result.stdout).requiresExternalReview, true);
  const failed = spawnSync(
    process.execPath,
    ['scripts/fleet-snapshot.mjs', 'backup', f.configPath, f.queue, f.snapshot, '--stopped'],
    { encoding: 'utf8' },
  );
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.equal(applicationError(failed), '{"ok":false,"code":"SNAPSHOT_REFUSED"}\n');
});

test('committed stopped WAL is consolidated without changing source main or WAL bytes', async (t) => {
  const f = setup(t);
  f.close();
  const code = `import {openFleet} from './src/platform/worker.js';import {readFileSync} from 'node:fs';const f=openFleet(JSON.parse(readFileSync(process.argv[1],'utf8')));f.db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');f.control('pause');f.submit({id:'wal-only',payload:{fixture:'committed WAL'}});process.send('ready');setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, f.configPath], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const exit = once(child, 'exit');
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await once(child, 'message', { signal: AbortSignal.timeout(10000) });
  child.kill('SIGKILL');
  await exit;
  const main = readFileSync(join(f.queue, 'fleet.sqlite')),
    wal = readFileSync(join(f.queue, 'fleet.sqlite-wal'));
  const result = backup(f);
  assert.deepEqual(readFileSync(join(f.queue, 'fleet.sqlite')), main);
  assert.deepEqual(readFileSync(join(f.queue, 'fleet.sqlite-wal')), wal);
  renameSync(f.queue, join(f.root, 'original-wal'));
  restore(f, result.manifestSha256);
  const restored = openFleet(f.config);
  try {
    assert.equal(
      restored.status('wal-only', { includePrivate: true }).payload.fixture,
      'committed WAL',
    );
    assert.equal(restored.stats().paused, true);
    assert.equal(restored.claim({ workerId: 'quarantined' }), null);
  } finally {
    restored.close();
  }
});
test('revocation is permanent and changed tenant or fingerprint cannot be restored', (t) => {
  const f = setup(t);
  f.fleet.control('revoke');
  f.close();
  const result = backup(f);
  renameSync(f.queue, join(f.root, 'old'));
  writeFileSync(f.configPath, JSON.stringify({ ...f.config, tenant: 'other' }), { mode: 0o600 });
  assert.throws(() => restore(f, result.manifestSha256));
  rmSync(f.queue, { recursive: true });
  writeFileSync(f.configPath, JSON.stringify(f.config), { mode: 0o600 });
  restore(f, result.manifestSha256);
  const restored = openFleet(f.config);
  try {
    assert.equal(restored.stats().revoked, true);
    assert.equal(restored.stats().paused, true);
    assert.throws(() => restored.control('resume'), /REVOKED/);
  } finally {
    restored.close();
  }
});

test('unsafe source configuration, directory links and hardlinked source databases are refused', (t) => {
  const f = setup(t);
  f.fleet.control('pause');
  f.close();
  chmodSync(f.configPath, 0o644);
  assert.throws(() => backup(f));
  chmodSync(f.configPath, 0o600);
  const alias = join(f.root, 'alias');
  linkSync(join(f.queue, 'fleet.sqlite'), alias);
  assert.throws(() => backup(f));
  unlinkSync(alias);
  rmSync(f.snapshot, { recursive: true, force: true });
  const sourceLink = join(f.root, 'source-link');
  symlinkSync(f.queue, sourceLink);
  assert.throws(() =>
    fleetSnapshot({
      action: 'backup',
      configPath: f.configPath,
      source: sourceLink,
      target: f.snapshot,
      stopped: true,
    }),
  );
});
test('concurrent target reservation publishes one complete snapshot and never overwrites it', async (t) => {
  const f = setup(t);
  f.fleet.control('pause');
  f.close();
  const run = () =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ['scripts/fleet-snapshot.mjs', 'backup', f.configPath, f.queue, f.snapshot, '--stopped'],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (b) => (stdout += b));
      child.stderr.on('data', (b) => (stderr += b));
      child.on('exit', (code) => resolve({ code, stdout, stderr }));
    });
  const outcomes = await Promise.all([run(), run()]);
  assert.equal(outcomes.filter((r) => r.code === 0).length, 1);
  assert.equal(outcomes.filter((r) => r.code === 1).length, 1);
  const receipt = JSON.parse(outcomes.find((r) => r.code === 0).stdout);
  assert.match(receipt.manifestSha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(readFileSync(join(f.snapshot, 'manifest.json'), 'utf8')).format, 1);
});

test('standalone built-in-only CLI preserves current worker default fingerprint normalization', (t) => {
  const f = setup(t);
  f.fleet.control('pause');
  f.close();
  const { leaseMs, maxJobs, ...minimal } = f.config;
  writeFileSync(f.configPath, JSON.stringify(minimal), { mode: 0o600 });
  const standalone = join(f.root, 'fleet-snapshot.mjs');
  writeFileSync(standalone, readFileSync('scripts/fleet-snapshot.mjs'), { mode: 0o600 });
  const launcher = join(f.root, 'operator.mjs');
  symlinkSync(standalone, launcher);
  const result = spawnSync(
    process.execPath,
    [launcher, 'backup', f.configPath, f.queue, f.snapshot, '--stopped'],
    { cwd: f.root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);
});
