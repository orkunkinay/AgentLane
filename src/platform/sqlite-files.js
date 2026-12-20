import { closeSync, lstatSync, openSync } from 'node:fs';

// For SQLite stores in a trusted, owner-only directory. This checks the
// filesystem entries a stopped restore can bring with it. SQLite opens them
// itself, so this cannot fence concurrent replacement by the same OS account.
const suffixes = ['-wal', '-shm', '-journal'];
function privateFile(info) {
  return info.isFile() && info.nlink === 1 && info.uid === process.getuid() && !(info.mode & 0o077);
}

export function privateSQLiteFiles(path) {
  if (!privateFile(lstatSync(path))) return false;
  return suffixes.every((suffix) => {
    const info = lstatSync(path + suffix, { throwIfNoEntry: false });
    return !info || privateFile(info);
  });
}

// Never recreate an absent main file alongside an orphaned recovery file.
// Competing first starts can race to create it. They must both validate the
// result, then use SQLite's own locking protocol to arbitrate ownership.
export function ensurePrivateSQLiteFiles(path) {
  const optional = (name) => lstatSync(name, { throwIfNoEntry: false });
  if (!optional(path)) {
    if (suffixes.some((suffix) => optional(path + suffix)) && !optional(path)) return false;
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return privateSQLiteFiles(path);
}
