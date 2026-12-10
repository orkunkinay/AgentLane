import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const legacySource = process.env.AGENTLANE_LEGACY_SOURCE;
const requirePause = process.argv.includes('--require-pause');
const measure = process.argv.includes('--measure');
const root = mkdtempSync(join(tmpdir(), 'al-emergency-lockout-'));
const { AttentionFirewall } = await import(
  pathToFileURL(join(source, 'src/attention-firewall.js'))
);
const { attentionControl, readActivePause } = await import(
  pathToFileURL(join(source, 'src/attention-control.js'))
);
const legacyFirewall = legacySource
  ? (await import(pathToFileURL(join(resolve(legacySource), 'src/attention-firewall.js'))))
      .AttentionFirewall
  : undefined;
const tool = join(source, 'scripts/attention.mjs');
const preload = join(root, 'interleave.mjs');
let holder;

function terminal(directory, action, { interleave, crash = false, executable = tool } = {}) {
  return spawnSync(
    process.execPath,
    [...(interleave ? ['--import', preload] : []), executable, action],
    {
      env: {
        ...process.env,
        AGENTLANE_STATE_DIR: directory,
        AGENTLANE_FIXTURE_CRASH: String(crash),
        AGENTLANE_FIXTURE_RETIREMENT: interleave ?? '',
      },
      encoding: 'utf8',
      timeout: 5000,
    },
  );
}

function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function startHolder(directory) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {DatabaseSync} from 'node:sqlite';" +
        "const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');" +
        "process.on('message',()=>{});process.send('locked');",
      join(directory, 'attention-control.sqlite'),
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  let timer;
  try {
    const [state] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit'),
      new Promise((resolve) => (timer = setTimeout(resolve, 3000, ['timeout']))),
    ]);
    assert.equal(state, 'locked');
    return child;
  } catch (error) {
    await stopHolder(child);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function stopHolder(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

function measureFence(firewall) {
  const generation = firewall.pauseGeneration();
  const samples = [];
  for (let run = 0; run < 7; run++) {
    const start = performance.now();
    for (let i = 0; i < 2000; i++) assert.equal(firewall.admissionFence(generation), undefined);
    samples.push(performance.now() - start);
  }
  return samples;
}

try {
  writeFileSync(
    preload,
    `
      import fs from 'node:fs';
      import { spawnSync } from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const original = fs.renameSync;
      fs.renameSync = function(from, to) {
        if (!to.endsWith('/' + process.env.AGENTLANE_FIXTURE_RETIREMENT))
          return original(from, to);
        const pause = spawnSync(process.execPath, [process.argv[1], 'pause'], {
          encoding: 'utf8', env: process.env, timeout: 3000,
        });
        process.stdout.write('peer-pause-status=' + pause.status + '\\n');
        const result = original(from, to);
        if (process.env.AGENTLANE_FIXTURE_CRASH === 'true') process.kill(process.pid, 'SIGKILL');
        return result;
      };
      syncBuiltinESMExports();
    `,
  );
  const directory = join(root, 'held-lock');
  success(terminal(directory, 'pause'));
  success(terminal(directory, 'resume'));
  const firewall = new AttentionFirewall('browser', { directory });
  const before = firewall.pauseGeneration();
  const healthyFence2000Ms = measure ? measureFence(firewall) : undefined;
  holder = await startHolder(directory);
  const start = performance.now();
  const pause = terminal(directory, 'pause');
  const pauseMs = performance.now() - start;
  const pausedWhileLockHeld = pause.status === 0 && firewall.admissionFence(before) === 'suspended';
  assert.equal(pausedWhileLockHeld, requirePause);
  if (requirePause) assert.equal(success(pause), 'Background dispatch paused');
  else assert.match(pause.stderr, /controls are busy/);
  const oldEmergency = requirePause ? readActivePause(directory) : undefined;
  if (requirePause) {
    assert.equal(success(terminal(directory, 'pause')), 'Background dispatch paused');
    assert.notEqual(readActivePause(directory), oldEmergency);
  }
  assert.match(terminal(directory, 'resume').stderr, /controls are busy/);
  await stopHolder(holder);
  holder = undefined;
  const pauseSurvivedControllerDeath = firewall.suspension() === 'suspended';
  assert.equal(pauseSurvivedControllerDeath, requirePause);
  if (requirePause) {
    assert.throws(
      () => attentionControl('resume', directory, { expectedPause: oldEmergency }),
      /pause changed/i,
    );
    assert.equal(firewall.suspension(), 'suspended');
  }
  let mixedVersion;
  if (legacyFirewall) {
    assert(requirePause);
    const legacy = new legacyFirewall('browser', { directory });
    const mirroredPauseVisible = legacy.suspension() === 'suspended';
    assert(mirroredPauseVisible);
    const markerIsDirectory = lstatSync(join(directory, 'attention-paused')).isDirectory();
    const legacyResume = terminal(directory, 'resume', {
      executable: join(resolve(legacySource), 'scripts/attention.mjs'),
    });
    assert.equal(legacyResume.status === 0, !markerIsDirectory);
    const currentReaderStillPaused = firewall.suspension() === 'suspended';
    assert(currentReaderStillPaused);
    assert.equal(legacy.suspension(), markerIsDirectory ? 'suspended' : undefined);
    mixedVersion = {
      mirroredPauseVisible,
      currentReaderStillPaused,
      legacyReaderAfterLegacyResume: markerIsDirectory ? 'paused' : 'enabled',
    };
  }
  success(terminal(directory, 'resume'));
  const prePauseFenceRejectedAfterResume =
    firewall.admissionFence(before) === 'paused during admission';
  assert.equal(prePauseFenceRejectedAfterResume, requirePause);
  const recoveredFence2000Ms = measure ? measureFence(firewall) : undefined;

  const interleavings = [];
  for (const crash of [false, true]) {
    const state = join(root, 'during-resume-' + crash);
    const observer = new AttentionFirewall('browser', { directory: state });
    mkdirSync(state, { mode: 0o700 });
    writeFileSync(join(state, 'attention-paused'), '', { mode: 0o600 });
    success(terminal(state, 'pause'));
    const resume = terminal(state, 'resume', { interleave: 'attention-last-pause', crash });
    assert.match(resume.stdout, requirePause ? /peer-pause-status=0/ : /peer-pause-status=1/);
    if (crash) assert.equal(resume.signal, 'SIGKILL');
    else assert.equal(resume.status, 0, resume.stderr);
    const newerPauseSurvived = observer.suspension() === 'suspended';
    assert.equal(newerPauseSurvived, requirePause);
    const legacyReaderAfterCrash =
      crash && legacyFirewall
        ? (new legacyFirewall('browser', { directory: state }).suspension() ?? 'enabled')
        : undefined;
    if (legacyReaderAfterCrash) assert.equal(legacyReaderAfterCrash, 'enabled');
    assert.equal(success(terminal(state, 'resume')), 'Background dispatch enabled');
    assert.equal(observer.suspension(), undefined);
    interleavings.push({
      crash,
      newerPauseSurvived,
      legacyReaderAfterCrash,
      freshResumeVerified: true,
    });
  }
  let duringReceipt;
  if (requirePause) {
    const state = join(root, 'during-receipt');
    const observer = new AttentionFirewall('browser', { directory: state });
    success(terminal(state, 'pause'));
    success(terminal(state, 'resume'));
    writeFileSync(join(state, 'attention-paused'), '', { mode: 0o600 });
    holder = await startHolder(state);
    success(terminal(state, 'pause'));
    await stopHolder(holder);
    holder = undefined;
    const resume = terminal(state, 'resume', { interleave: 'attention-last-emergency-pause' });
    assert.match(success(resume), /peer-pause-status=0/);
    assert.equal(observer.suspension(), 'suspended');
    assert.equal(success(terminal(state, 'resume')), 'Background dispatch enabled');
    duringReceipt = { newerPauseSurvived: true, freshResumeVerified: true };
  }
  console.log(
    JSON.stringify({
      pauseMs,
      pausedWhileLockHeld,
      pauseSurvivedControllerDeath,
      prePauseFenceRejectedAfterResume,
      healthyFence2000Ms,
      recoveredFence2000Ms,
      interleavings,
      duringReceipt,
      mixedVersion,
    }),
  );
} finally {
  if (holder) await stopHolder(holder);
  rmSync(root, { recursive: true, force: true });
}
