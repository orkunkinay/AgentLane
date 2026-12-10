import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import test from 'node:test';
import {
  createWorkspaceRuntimeLease,
  observeWorkspaceRuntimeLease,
} from '../src/workspace-runtime-lease.js';

test('workspace lease revocation is connection scoped and replacing its directory cannot restore it', (t) => {
  const original = createWorkspaceRuntimeLease();
  const peer = createWorkspaceRuntimeLease();
  const observer = observeWorkspaceRuntimeLease(original.directory);
  const peerObserver = observeWorkspaceRuntimeLease(peer.directory);
  t.after(() => {
    observer.close();
    peerObserver.close();
    original.revoke();
    peer.revoke();
  });

  observer.requireActive();
  peerObserver.requireActive();
  assert.equal(existsSync(original.directory), false);
  assert.equal(existsSync(peer.directory), false);
  original.revoke();
  mkdirSync(original.directory, { mode: 0o700 });
  t.after(() => rmdirSync(original.directory));
  assert.throws(
    () => observer.requireActive(),
    (error) => error.details?.code === 'RUNTIME_CONNECTION_ENDED',
  );
  peerObserver.requireActive();
});

test('workspace lease discovery refuses a symlink even to a private directory', (t) => {
  const lease = createWorkspaceRuntimeLease();
  const link = `${lease.directory}-link`;
  symlinkSync(lease.directory, link);
  t.after(() => {
    unlinkSync(link);
    lease.revoke();
  });
  assert.throws(
    () => observeWorkspaceRuntimeLease(link),
    (error) => error.details?.code === 'RUNTIME_CONNECTION_ENDED',
  );
});

test('closing an unattached workspace lease cleans up its endpoint', () => {
  const lease = createWorkspaceRuntimeLease();
  assert(existsSync(lease.directory));
  lease.revoke();
  assert.equal(existsSync(lease.directory), false);
});
