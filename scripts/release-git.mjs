// Read only the selected checkout. Never borrow Git routing or operator config.
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function releaseGit(root, args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  });
  const options = {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  };
  const flags = [
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.excludesFile=/dev/null',
    '-c',
    'core.attributesFile=/dev/null',
  ];
  try {
    const marker = lstatSync(join(root, '.git'));
    if (marker.isSymbolicLink() || (!marker.isDirectory() && !marker.isFile())) return null;
    const top = execFileSync('git', [...flags, 'rev-parse', '--show-toplevel'], options).trim();
    if (realpathSync(top) !== realpathSync(root)) return null;
  } catch {
    return null;
  }
  try {
    return execFileSync('git', [...flags, ...args], options);
  } catch {
    throw Error('Cannot inspect source Git state');
  }
}
