import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const run = promisify(execFile);
const { stdout } = await run(process.execPath, ['scripts/stage-vscode.mjs']);
const root = await mkdtemp(join(tmpdir(), 'agentlane-editor-'));
try {
  const profile = join(root, 'profile');
  await mkdir(join(profile, 'User'), { recursive: true });
  await writeFile(
    join(profile, 'User', 'settings.json'),
    JSON.stringify({
      'workbench.startupEditor': 'none',
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoCheckUpdates': false,
      'extensions.autoUpdate': false,
    }),
  );
  await run(
    '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    [
      '--user-data-dir=' + profile,
      '--extensions-dir=' + join(root, 'extensions'),
      '--skip-welcome',
      '--skip-release-notes',
      '--extensionDevelopmentPath=' + stdout.trim(),
      '--extensionTestsPath=' + resolve('experiments/vscode-host.cjs'),
    ],
    {
      env: {
        ...process.env,
        AGENTLANE_EDITOR_FIXTURE: root,
        AGENTLANE_FIXTURE_NODE: process.execPath,
      },
      timeout: 90000,
      maxBuffer: 1024 * 1024,
    },
  );
  console.log(await readFile(join(root, 'verified.json'), 'utf8'));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
