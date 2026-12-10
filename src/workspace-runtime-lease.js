import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoordinationError } from '../extension/errors.js';

export function createWorkspaceRuntimeLease() {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-workspace-'));
  return {
    directory,
    revoke() {
      try {
        rmdirSync(directory);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}

function privateDirectory(info) {
  return info.isDirectory() && info.uid === BigInt(process.getuid()) && (info.mode & 0o077n) === 0n;
}

function ended() {
  return new CoordinationError('RUNTIME_CONNECTION_ENDED', 'The workspace runtime lease ended.');
}

export function observeWorkspaceRuntimeLease(directory) {
  let fd, original;
  try {
    // Hold the original inode so a recreated path cannot reuse its identity.
    fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    original = fstatSync(fd, { bigint: true });
    if (!privateDirectory(original)) throw ended();
  } catch {
    if (fd !== undefined) closeSync(fd);
    throw ended();
  }
  let revoked = false;
  return {
    requireActive() {
      if (!revoked) {
        try {
          const current = lstatSync(directory, { bigint: true });
          if (
            privateDirectory(current) &&
            current.dev === original.dev &&
            current.ino === original.ino
          )
            return;
        } catch {
          // An inaccessible lease grants no commit authority.
        }
        revoked = true;
      }
      throw ended();
    },
    close() {
      revoked = true;
      if (fd !== undefined) {
        closeSync(fd);
        fd = undefined;
      }
    },
  };
}
