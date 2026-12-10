import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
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
  original.revoke();
  mkdirSync(original.directory, { mode: 0o700 });
  assert.throws(
    () => observer.requireActive(),
    (error) => error.details?.code === 'RUNTIME_CONNECTION_ENDED',
  );
  peerObserver.requireActive();
});

test('workspace lease discovery refuses a symlink even to a private directory', (t) => {
  const lease = createWorkspaceRuntimeLease();
  const target = `${lease.directory}-target`;
  renameSync(lease.directory, target);
  symlinkSync(target, lease.directory);
  t.after(() => {
    unlinkSync(lease.directory);
    rmdirSync(target);
  });
  assert.throws(
    () => observeWorkspaceRuntimeLease(lease.directory),
    (error) => error.details?.code === 'RUNTIME_CONNECTION_ENDED',
  );
});
