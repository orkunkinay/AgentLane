// Operator publishes one exact staged revision as a new local file. Hard linking
// a completed sibling file ensures concurrent creators cannot overwrite each other.
import { openSync, closeSync, writeFileSync, fsyncSync, linkSync, unlinkSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function exportRevision(workspace, name, version, destination) {
  const document = workspace.read(name);
  if (!Number.isSafeInteger(version) || document.version !== version)
    throw Error('The selected staged revision has changed.');
  const path = resolve(destination),
    temporary = join(dirname(path), '.agentlane-export-' + randomUUID());
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, document.body, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(temporary, path);
  } finally {
    unlinkSync(temporary);
  }
}
