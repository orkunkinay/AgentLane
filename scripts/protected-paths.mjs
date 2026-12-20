// Advisory metadata checks for explicitly selected code paths. Never inspect file contents.
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, relative, dirname, basename, join, sep } from 'node:path';
const protectedFolders = new Set(['Desktop', 'Documents', 'Downloads']);
const labels = {
  node: 'the Node runtime',
  checkout: 'this checkout',
  launcher: 'the native launcher',
  source: 'the registered source target',
};
function folderWithin(home, target) {
  const value = relative(home, target);
  if (!value || value === '..' || value.startsWith('..' + sep) || resolve(home, value) !== target)
    return null;
  const first = value.split(sep)[0];
  return protectedFolders.has(first) ? first : null;
}
async function resolveExisting(path, canonicalize) {
  let current = path;
  const suffix = [];
  for (let depth = 0; depth < 128; depth++) {
    try {
      return join(await canonicalize(current), ...suffix);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
      const parent = dirname(current);
      if (parent === current) return null;
      suffix.unshift(basename(current));
      current = parent;
    }
  }
  return null;
}
export async function protectedFolder(
  path,
  { platform = process.platform, home = homedir(), canonicalize = realpath } = {},
) {
  if (
    platform !== 'darwin' ||
    typeof path !== 'string' ||
    !path ||
    path.includes('\0') ||
    typeof home !== 'string' ||
    !home
  )
    return null;
  try {
    const base = resolve(home),
      target = resolve(path);
    const lexical = folderWithin(base, target);
    if (lexical) return lexical;
    const [actualHome, actualTarget] = await Promise.all([
      resolveExisting(base, canonicalize),
      resolveExisting(target, canonicalize),
    ]);
    return actualHome && actualTarget ? folderWithin(actualHome, actualTarget) : null;
  } catch {
    return null;
  }
}
export async function protectedPathAdvisory(targets, options) {
  const affected = new Set();
  for (const { role, path } of targets) {
    if (Object.hasOwn(labels, role) && (await protectedFolder(path, options)))
      affected.add(labels[role]);
  }
  if (!affected.size) return undefined;
  const names = [...affected];
  const subject =
    names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
  return `macOS startup advisory. ${subject[0].toUpperCase() + subject.slice(1)} ${names.length === 1 ? 'uses' : 'use'} macOS protected folder paths. Browser-launched startup may stall there. Prefer a private ~/Developer/AgentLane checkout and keep Node and launcher targets outside Desktop, Documents and Downloads.`;
}
