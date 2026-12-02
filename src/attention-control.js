import { mkdirSync, lstatSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './paths.js';

export function attentionControl(action, directory = stateDir) {
  if (!['pause', 'resume', 'status'].includes(action)) throw Error('Use pause, resume or status.');
  if (action === 'pause') mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('State directory must be private.');
  const marker = join(directory, 'attention-paused');
  if (action === 'pause') {
    try {
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  } else if (action === 'resume') {
    try {
      unlinkSync(marker);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return Boolean(lstatSync(marker, { throwIfNoEntry: false }));
}
