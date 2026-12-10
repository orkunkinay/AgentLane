import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoordinationError } from '../extension/errors.js';

const openFlags = constants.O_NONBLOCK | constants.O_NOFOLLOW;
const endpointName = 'owner';

function ownerOnly(info) {
  return info.uid === BigInt(process.getuid()) && (info.mode & 0o077n) === 0n;
}

function removeEndpoint(directory, identity) {
  const endpoint = join(directory, endpointName);
  try {
    const named = lstatSync(endpoint, { bigint: true });
    if (identity && (named.dev !== identity.dev || named.ino !== identity.ino)) return false;
    unlinkSync(endpoint);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // After the adapter removes the endpoint, the creator has no more paths to clean.
    if (identity) return false;
  }
  rmdirSync(directory);
  return true;
}

export function createWorkspaceRuntimeLease() {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-workspace-'));
  const endpoint = join(directory, endpointName);
  let reader, writer, identity;
  try {
    execFileSync('/usr/bin/mkfifo', ['-m', '600', endpoint], { stdio: 'ignore', timeout: 1000 });
    // The temporary reader allows the creator to open its nonblocking writer before spawning.
    reader = openSync(endpoint, constants.O_RDONLY | openFlags);
    writer = openSync(endpoint, constants.O_WRONLY | openFlags);
    identity = fstatSync(writer, { bigint: true });
  } catch (error) {
    if (writer !== undefined) closeSync(writer);
    removeEndpoint(directory);
    throw error;
  } finally {
    if (reader !== undefined) closeSync(reader);
  }
  return {
    directory,
    revoke() {
      if (writer !== undefined) {
        closeSync(writer);
        writer = undefined;
      }
      removeEndpoint(directory, identity);
    },
  };
}

function ended() {
  return new CoordinationError('RUNTIME_CONNECTION_ENDED', 'The workspace runtime lease ended.');
}

export function observeWorkspaceRuntimeLease(directory) {
  let fd;
  const byte = Buffer.alloc(1);
  function close() {
    if (fd === undefined) return;
    closeSync(fd);
    fd = undefined;
  }
  function requireActive() {
    if (fd !== undefined) {
      try {
        readSync(fd, byte, 0, 1, null);
      } catch (error) {
        // The owner never sends data. A would-block read proves the kernel still has a writer.
        if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK') return;
      }
      close();
    }
    throw ended();
  }
  try {
    const parent = lstatSync(directory, { bigint: true });
    if (!parent.isDirectory() || !ownerOnly(parent)) throw ended();
    fd = openSync(join(directory, endpointName), constants.O_RDONLY | openFlags);
    const identity = fstatSync(fd, { bigint: true });
    if (!identity.isFIFO() || !ownerOnly(identity)) throw ended();
    // Keep only the open endpoints once attached. Nobody can reopen the FIFO by path.
    if (!removeEndpoint(directory, identity)) throw ended();
    requireActive();
    return { requireActive, close };
  } catch {
    close();
    throw ended();
  }
}
