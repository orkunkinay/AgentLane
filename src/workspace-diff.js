import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A fixed executable, arguments and environment. Document content only reaches data files.
export function workspaceDiff({ original, body, version }) {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-diff-'));
  try {
    writeFileSync(join(directory, 'original'), original, { mode: 0o600 });
    writeFileSync(join(directory, 'staged'), body, { mode: 0o600 });
    const result = spawnSync('/usr/bin/diff', ['-u', 'original', 'staged'], {
      cwd: directory,
      env: { LC_ALL: 'C' },
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 512 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    if (result.error || (result.status !== 0 && result.status !== 1))
      throw Error('Background diff failed or exceeded its output or time limit.');
    return { version, changed: result.status === 1, diff: result.stdout };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
