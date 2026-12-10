import { lstatSync, mkdtempSync, opendirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const pauseTokenName = new RegExp(`^${uuidPattern}$`);
const fileName = new RegExp(`^\\.attention-([1-9][0-9]{0,9})-${uuidPattern}$`);
const directoryName = /^\.attention-directory-([1-9][0-9]{0,9})-[a-zA-Z0-9]{6}$/;
const optionalStat = { bigint: true, throwIfNoEntry: false };

export function attentionDraftPath(directory) {
  return join(directory, `.attention-${process.pid}-${randomUUID()}`);
}

export function createAttentionDraftDirectory(directory) {
  return mkdtempSync(join(directory, `.attention-directory-${process.pid}-`));
}

function ownerExited(pid) {
  if (pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

function privateStat(path) {
  const info = lstatSync(path, optionalStat);
  if (info?.uid === BigInt(process.getuid()) && (info.mode & 0o077n) === 0n) return info;
}

function reclaimDirectory(path) {
  const original = privateStat(path);
  if (!original?.isDirectory()) return;
  const names = readdirSync(path);
  if (names.length > 2 || (names.length === 2 && !names.includes('generation'))) return;
  const children = [];
  for (const name of names) {
    if (name !== 'generation' && !pauseTokenName.test(name)) return;
    const child = join(path, name);
    const entry = privateStat(child);
    if (!entry?.isFile() || entry.size > (name === 'generation' ? 36n : 0n)) return;
    children.push(child);
  }
  const current = privateStat(path);
  if (!current?.isDirectory() || original.dev !== current.dev || original.ino !== current.ino)
    return;
  for (const child of children) unlinkSync(child);
  rmdirSync(path);
}

export function reclaimAttentionDrafts(directory) {
  // Resume recovers abandoned work after the decision, with a bounded scan of private state.
  let reader;
  try {
    if (!privateStat(directory)?.isDirectory()) return;
    reader = opendirSync(directory);
    for (let i = 0; i < 64; i++) {
      const entry = reader.readSync();
      if (!entry) break;
      const file = entry.isFile() && fileName.exec(entry.name);
      const folder = entry.isDirectory() && directoryName.exec(entry.name);
      if (!file && !folder) continue;
      if (!ownerExited(Number((file || folder)[1]))) continue;
      const path = join(directory, entry.name);
      try {
        if (folder) reclaimDirectory(path);
        else {
          const info = privateStat(path);
          if (info?.isFile() && info.size <= 36n) unlinkSync(path);
        }
      } catch {
        // Another recovery may have removed the draft, or it may still require inspection.
      }
    }
  } catch {
    // Draft recovery must not hide the outcome of an attention decision.
  } finally {
    try {
      reader?.closeSync();
    } catch {
      // Ignore errors closing a best-effort diagnostic scan.
    }
  }
}
