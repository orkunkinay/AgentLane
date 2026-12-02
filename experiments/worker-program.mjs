// Exercise the generated LaunchAgent without registering it in the operator's login session.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

export async function workerProgram(root, directory, env, fallbackArgs) {
  if (process.platform !== 'darwin') {
    return { ProgramArguments: [process.execPath, ...fallbackArgs], EnvironmentVariables: env };
  }
  const run = promisify(execFile);
  const { stdout: plist } = await run(process.execPath, ['scripts/queue-service.mjs', directory], {
    env,
  });
  const servicePath = join(root, 'worker.plist');
  await writeFile(servicePath, plist);
  const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', servicePath]);
  const service = JSON.parse(stdout);
  assert.equal(service.ProcessType, 'Background');
  assert.equal(service.EnvironmentVariables.AGENTLANE_STATE_DIR, env.AGENTLANE_STATE_DIR);
  return service;
}
