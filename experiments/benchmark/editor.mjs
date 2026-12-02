import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const run = promisify(execFile);
export async function runEditor(root, test, signal) {
  const { stdout } = await run(process.execPath, ['scripts/stage-vscode.mjs']);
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
      '--extensionTestsPath=' + resolve(test),
    ],
    {
      env: {
        ...process.env,
        AGENTLANE_EDITOR_FIXTURE: root,
        AGENTLANE_STATE_DIR: join(root, 'runtime-state'),
        AGENTLANE_FIXTURE_NODE: process.execPath,
      },
      signal,
      timeout: 90000,
      maxBuffer: 1024 * 1024,
    },
  );
  return JSON.parse(await readFile(join(root, 'verified.json'), 'utf8'));
}
