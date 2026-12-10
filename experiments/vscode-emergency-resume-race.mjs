import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { openControlFixture } from './vscode-control-fixture.mjs';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireObservation = process.argv.includes('--require-observation');
const lockCheck = process.argv.includes('--lock-check');
assert(!lockCheck || requireObservation);
const root = mkdtempSync(join(tmpdir(), 'al-vscode-emergency-resume-'));
const directory = join(root, 'attention');
process.env.AGENTLANE_STATE_DIR = directory;
const marker = join(directory, 'attention-paused');
const firewall = new AttentionFirewall('browser', { directory });
let host;

function terminal(action) {
  return execFileSync(process.execPath, [join(source, 'scripts/attention.mjs'), action], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function race(change) {
  let picks = 0;
  let intendedPause;
  host.setPicker((choices) => {
    picks++;
    change();
    intendedPause = readFileSync(marker, 'utf8');
    return choices[0];
  });
  const errors = host.errors.length;
  await host.send({ type: 'act', key: 'emergencyResume', revision: host.models.at(-1).revision });
  assert.equal(picks, 1);
  const markerPreserved = existsSync(marker) && readFileSync(marker, 'utf8') === intendedPause;
  const dispatchBlocked = firewall.admissionFence(firewall.pauseGeneration()) === 'suspended';
  const dashboardPaused = /background dispatch paused/i.test(host.models.at(-1).status);
  assert.equal(markerPreserved, requireObservation);
  assert.equal(dispatchBlocked, requireObservation);
  assert.equal(dashboardPaused, requireObservation);
  if (requireObservation) assert.match(host.errors[errors], /pause changed/i);
  else assert.equal(host.errors.length, errors);
  return { markerPreserved, dispatchBlocked, dashboardPaused };
}

async function verifyControllerLock(paused) {
  terminal(paused ? 'pause' : 'resume');
  const selected = paused ? readFileSync(marker, 'utf8') : undefined;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { DatabaseSync } from 'node:sqlite';" +
        "const db = new DatabaseSync(process.argv[1]); db.exec('BEGIN IMMEDIATE');" +
        "process.on('message', () => {}); process.send('locked');",
      join(directory, 'attention-control.sqlite'),
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  const exited = once(child, 'exit');
  let timeout;
  try {
    const [state] = await Promise.race([
      once(child, 'message'),
      exited.then(() => ['exited']),
      new Promise((resolve) => {
        timeout = setTimeout(resolve, 3000, ['timeout']);
      }),
    ]);
    assert.equal(state, 'locked');
    assert.equal(terminal('status'), 'Background dispatch ' + (paused ? 'paused' : 'enabled'));
    const start = performance.now();
    assert.throws(() => terminal('resume'), /dispatch controls are busy/i);
    const blockedResumeMs = performance.now() - start;
    assert.throws(() => terminal('pause'), /dispatch controls are busy/i);
    if (paused) assert.equal(readFileSync(marker, 'utf8'), selected);
    else assert(!existsSync(marker));
    assert.equal(firewall.suspension(), paused ? 'suspended' : undefined);
    return { blockedResumeMs, initiallyPaused: paused, dispatchStatePreserved: true };
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
}

try {
  host = await openControlFixture(root, source, { staged: true });
  await host.showDashboard();
  terminal('pause');
  await host.execute('refresh');
  const roundTrip = await race(() => {
    terminal('resume');
    terminal('pause');
  });
  terminal('pause');
  await host.execute('refresh');
  const repeatedPause = await race(() => terminal('pause'));

  terminal('pause');
  await host.execute('refresh');
  host.setPicker(([first]) => first);
  await host.execute('emergencyResume');
  assert(!existsSync(marker));
  assert.equal(firewall.admissionFence(firewall.pauseGeneration()), undefined);
  assert(/background dispatch enabled/i.test(host.models.at(-1).status));
  let enabledPickerCount = 0;
  host.setPicker(([first]) => {
    enabledPickerCount++;
    terminal('pause');
    return first;
  });
  await host.execute('emergencyResume');
  assert.equal(enabledPickerCount, requireObservation ? 0 : 1);
  assert(!existsSync(marker));
  let contention;
  if (lockCheck) {
    const existingPause = await verifyControllerLock(true);
    assert.equal(terminal('resume'), 'Background dispatch enabled');
    assert(!existsSync(marker));
    const enabled = await verifyControllerLock(false);
    assert.equal(terminal('pause'), 'Background dispatch paused');
    assert.equal(firewall.suspension(), 'suspended');
    contention = { existingPause, enabled, recoveredAfterControllerExit: true };
  }
  console.log(
    JSON.stringify({
      roundTrip,
      repeatedPause,
      freshResumeVerified: true,
      enabledPickerCount,
      contention,
    }),
  );
} finally {
  host?.close();
  rmSync(root, { recursive: true, force: true });
}
