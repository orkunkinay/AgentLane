import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { validateBody } from './workspace.js';

// Only merge bounded literal text. A conflicted result never becomes an editor change.
export function mergeText(current, original, staged) {
  for (const body of [current, original, staged]) validateBody(body);
  const dir = mkdtempSync(join(tmpdir(), 'agentlane-merge-'));
  try {
    for (const [name, body] of Object.entries({ current, original, staged }))
      writeFileSync(join(dir, name), body, { mode: 0o600, flag: 'wx' });
    const result = spawnSync(
      '/usr/bin/git',
      ['merge-file', '--stdout', '--', 'current', 'original', 'staged'],
      {
        cwd: dir,
        env: {
          PATH: '/usr/bin:/bin',
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CEILING_DIRECTORIES: dirname(dir),
        },
        timeout: 2500,
        killSignal: 'SIGKILL',
        maxBuffer: 512 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    if (result.error || result.status === null || result.status < 0 || result.status > 127)
      throw Error('Text merge failed.');
    if (result.status !== 0) throw Error('Text changes overlap. Review and resolve them manually.');
    const merged = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout);
    validateBody(merged);
    return merged;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
