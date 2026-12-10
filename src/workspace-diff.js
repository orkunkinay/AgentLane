import { runWorkspaceHelper } from './workspace-helper.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A fixed executable, arguments and environment. Document content only reaches data files.
export async function workspaceDiff({ original, body, version }, signal) {
  const directory = mkdtempSync(join(tmpdir(), 'agentlane-diff-'));
  try {
    writeFileSync(join(directory, 'original'), original, { mode: 0o600 });
    writeFileSync(join(directory, 'staged'), body, { mode: 0o600 });
    const result = await runWorkspaceHelper('/usr/bin/diff', ['-u', 'original', 'staged'], {
      cwd: directory,
      env: { LC_ALL: 'C' },
      timeout: 2000,
      maxBuffer: 512 * 1024,
      signal,
      encoding: 'utf8',
    });
    if (result.status !== 0 && result.status !== 1)
      throw Error('Background diff failed or exceeded its output or time limit.');
    return { version, changed: result.status === 1, diff: result.stdout };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
