import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// Older supported Node 22 versions canonicalize module filenames but can
// leave argv[1] under a symlinked parent (e.g. /var on macOS).
export function isEntrypoint(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const path = process.argv[1];
  if (!path || !isAbsolute(path)) return false;
  return path === meta.filename || realpathSync(path) === meta.filename;
}
