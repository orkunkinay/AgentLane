import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ControlRegistry } from '../src/control-registry.js';

function run(args, expectedError) {
  const child = spawnSync(
    process.execPath,
    ['--no-warnings', resolve('scripts/runtime-control.mjs'), ...args],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  if (expectedError) {
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.deepEqual(JSON.parse(child.stderr), { ok: false, code: expectedError });
    return;
  }
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  return JSON.parse(child.stdout);
}
function fixture(t, close = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'registry-command-'));
  const directory = join(root, 'PRIVATE_operator');
  t.after(() => {
    close();
    rmSync(root, { recursive: true, force: true });
  });
  return directory;
}
function live(t) {
  let registry;
  const directory = fixture(t, () => registry?.close());
  registry = new ControlRegistry(directory, true);
  const id = registry.start(['browser']);
  return { directory, registry, id };
}
test('runtime operator discovery and invalid invocations are inert and omit paths', (t) => {
  const directory = fixture(t);
  const help = run(['--help']);
  assert(help.mutates.includes('cancel'));
  assert.deepEqual(help.commands.observe, ['directory', 'connection']);
  for (const args of [
    ['init', directory, 'unexpected'],
    ['list', directory, 'other'],
    ['history', directory],
    ['observe', directory, ''],
    ['attention', directory, '--json'],
    ['__proto__', directory],
    ['cancel', directory, '--help'],
    ['--help', directory],
  ])
    run(args, 'INVALID_COMMAND');
  assert(!existsSync(directory));
  run(['list', directory], 'REGISTRY_UNAVAILABLE');
  assert.deepEqual(run(['init', directory]), []);
  run(['init', directory], 'INITIALIZATION_UNCONFIRMED');
});
test('extra flags and invalid conditions cannot change a connection or handoff', (t) => {
  const { registry, id, directory } = live(t);
  const token = registry.controlObservation(id).version;
  registry.requestHandoff(id, 'browser', '-help', 'manual_review');
  for (const args of [
    ['pause', directory, id, 'typo'],
    ['cancel', directory, id, '--if-version'],
    ['cancel', directory, id, '--if-version', ''],
    ['cancel', directory, id, '--if-version', 'not-version'],
    ['resume', directory, id, '--versions', token],
    ['take', directory, id, '-help'],
    ['take', directory, id, '--', '-help', 'extra'],
    ['decline', directory, id, '-help', 'other'],
  ])
    run(args, 'INVALID_COMMAND');
  assert.equal(registry.controlObservation(id).version, token);
  assert.equal(registry.handoffStatus(id, '-help').state, 'waiting');
  assert.equal(run(['requests', directory])[0].request, '-help');
  run(['take', directory, id, '--', '-help']);
  assert.equal(registry.handoffStatus(id, '-help').state, 'human_control');
  run(['decline', directory, id, '--', '-help'], 'HANDOFF_CHANGED');
  run(['handback', directory, id, '--', '-help']);
  assert.equal(registry.handoffStatus(id, '-help').state, 'returned');
});
test('conditional control survives heartbeat but refuses a stale selection after a second pause', (t) => {
  const { registry, id, directory } = live(t);
  const other = registry.start(['workspace']);
  const observed = run(['observe', directory, id]);
  assert.equal(observed.id, id);
  assert.equal(observed.control, 'enabled');
  assert.match(observed.version, /^[A-F0-9]{32}$/);
  registry.heartbeat(id);
  const reply = run(['pause', directory, id, '--if-version', observed.version]);
  assert.deepEqual(
    reply.map((row) => row.id),
    [id],
  );
  const paused = run(['observe', directory, id]);
  registry.set(id, 'enabled');
  registry.set(id, 'paused');
  run(['resume', directory, id, '--if-version', paused.version], 'CONNECTION_CONTROL_CHANGED');
  run(['cancel', directory, id, '--if-version', observed.version], 'CONNECTION_CONTROL_CHANGED');
  assert.equal(registry.controlState(id), 'paused');
  assert.equal(registry.controlState(other), 'enabled');
  run(['resume', directory, id]);
  assert.equal(registry.controlState(id), 'enabled');
  run(['cancel', directory, id]);
  assert.equal(registry.controlState(id), 'cancelled');
  run(['resume', directory, id], 'CONNECTION_UNAVAILABLE');
  run(['observe', directory, 'missing'], 'CONNECTION_UNAVAILABLE');
});
test('a legacy conditional decision becomes stale on the first operator write', (t) => {
  const { registry, id, directory } = live(t);
  // An already-open older registration can lack a version after schema migration.
  registry.db.prepare('DELETE FROM agent_control_version WHERE agent=?').run(id);
  assert.equal(run(['observe', directory, id]).version, 'legacy');
  run(['pause', directory, id, '--if-version', 'legacy']);
  run(['resume', directory, id, '--if-version', 'legacy'], 'CONNECTION_CONTROL_CHANGED');
  assert.equal(registry.controlState(id), 'paused');
});
