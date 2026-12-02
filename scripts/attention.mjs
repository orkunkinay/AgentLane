import { mkdirSync, lstatSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from '../src/paths.js';
const action = process.argv[2];
if (!['pause', 'resume', 'status'].includes(action)) throw Error('Use pause, resume or status.');
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const directory = lstatSync(stateDir);
if (!directory.isDirectory() || directory.uid !== process.getuid() || directory.mode & 0o077)
  throw Error('State directory must be private.');
const marker = join(stateDir, 'attention-paused');
if (action === 'pause') {
  try {
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
if (action === 'resume') {
  try {
    unlinkSync(marker);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
console.log(
  lstatSync(marker, { throwIfNoEntry: false })
    ? 'Background dispatch paused'
    : 'Background dispatch enabled',
);
