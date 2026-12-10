import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(process.env.AGENTLANE_TEST_SOURCE ?? '.');
const requireCleanup = process.argv.includes('--require-cleanup');
const { attentionControl, readActivePause } = await import(
  pathToFileURL(join(source, 'src/attention-control.js'))
);
const { AttentionFirewall } = await import(
  pathToFileURL(join(source, 'src/attention-firewall.js'))
);
const root = mkdtempSync(join(tmpdir(), 'al-attention-crash-matrix-'));
const preload = join(root, 'fault.mjs');
const tool = join(source, 'scripts/attention.mjs');
const cases = [
  { name: 'created-draft', action: 'pause', hook: 'draft', paused: false },
  { name: 'written-intent', action: 'pause', hook: 'intent', paused: false },
  { name: 'seeded-generation', action: 'pause', hook: 'seed', paused: false },
  { name: 'published-directory', action: 'pause', hook: 'directory', paused: true },
  { name: 'linked-reassertion', action: 'pause', hook: 'linked', before: true, paused: true },
  { name: 'advanced-generation', action: 'resume', hook: 'generation', before: true, paused: true },
  { name: 'resume-draft', action: 'resume', hook: 'before-generation', before: true, paused: true },
  { name: 'removed-last-entry', action: 'resume', hook: 'entry', before: true, paused: true },
  { name: 'removed-marker', action: 'resume', hook: 'rmdir', before: true, paused: false },
  { name: 'pause-out-of-space', action: 'pause', hook: 'intent', error: 'ENOSPC', paused: false },
  {
    name: 'resume-out-of-space',
    action: 'resume',
    hook: 'generation',
    error: 'ENOSPC',
    before: true,
    paused: true,
  },
  {
    name: 'resume-directory-denied',
    action: 'resume',
    hook: 'rmdir',
    error: 'EACCES',
    before: true,
    paused: true,
  },
];

function countDrafts(directory) {
  return readdirSync(directory).filter((name) => name.startsWith('.attention-')).length;
}

function runFault(directory, scenario) {
  return spawnSync(process.execPath, ['--import', preload, tool, scenario.action], {
    env: {
      ...process.env,
      AGENTLANE_STATE_DIR: directory,
      AGENTLANE_FIXTURE_HOOK: scenario.hook,
      AGENTLANE_FIXTURE_ERROR: scenario.error ?? '',
    },
    encoding: 'utf8',
    timeout: 6000,
  });
}

async function verifyLiveDraft(directory) {
  const child = spawn(process.execPath, ['--import', preload, tool, 'pause'], {
    env: {
      ...process.env,
      AGENTLANE_STATE_DIR: directory,
      AGENTLANE_FIXTURE_HOOK: 'intent',
      AGENTLANE_FIXTURE_ERROR: '',
      AGENTLANE_FIXTURE_HOLD: 'true',
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = once(child, 'exit');
  let timeout;
  try {
    const [state] = await Promise.race([
      once(child, 'message'),
      exited,
      new Promise((resolve) => (timeout = setTimeout(resolve, 3000, ['timeout']))),
    ]);
    assert.equal(state, 'holding-draft');
    assert.equal(countDrafts(directory), 1);
    assert.equal(attentionControl('resume', directory), false);
    assert.equal(countDrafts(directory), 1);
    writeFileSync(join(directory, 'release-draft'), '', { mode: 0o600 });
    const [code] = await exited;
    assert.equal(code, 0);
    assert.equal(attentionControl('status', directory), true);
    assert.equal(attentionControl('resume', directory), false);
    assert.equal(countDrafts(directory), 0);

    const unrelated = join(directory, '.attention-' + randomUUID());
    const unsafe = mkdtempSync(join(directory, `.attention-directory-${child.pid}-`));
    const unexpected = join(unsafe, 'generation');
    writeFileSync(unrelated, 'preserve fixture', { mode: 0o600 });
    symlinkSync(unrelated, unexpected);
    assert.equal(attentionControl('resume', directory), false);
    assert.equal(readFileSync(unrelated, 'utf8'), 'preserve fixture');
    assert.equal(readFileSync(unexpected, 'utf8'), 'preserve fixture');
  } finally {
    clearTimeout(timeout);
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (child.pid) await exited;
  }
}

try {
  writeFileSync(
    preload,
    `
    import fs from 'node:fs';
    import path from 'node:path';
    import { spawnSync } from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const root = process.env.AGENTLANE_STATE_DIR;
    const hook = process.env.AGENTLANE_FIXTURE_HOOK;
    const error = process.env.AGENTLANE_FIXTURE_ERROR;
    const marker = path.join(root, 'attention-paused');
    const generation = path.join(root, 'attention-last-pause');
    if (hook === 'repause') {
      const open = fs.opendirSync;
      fs.opendirSync = function (directory, ...args) {
        if (directory === root) {
          const result = spawnSync(process.execPath, [process.argv[1], 'pause'], {
            env: process.env, encoding: 'utf8', timeout: 3000,
          });
          if (result.status !== 0) throw Error(result.stderr);
        }
        return open(directory, ...args);
      };
    }
    function wrap(api, label, matches, before = false) {
      const original = fs[api];
      fs[api] = function (...args) {
        if (hook !== label || !matches(...args)) return original(...args);
        if (error) throw Object.assign(Error('fixture ' + error), { code: error });
        if (before) {
          process.stdout.write('fixture-fault=' + label + '\\n');
          process.kill(process.pid, 'SIGKILL');
        }
        const result = original(...args);
        if (process.env.AGENTLANE_FIXTURE_HOLD === 'true') {
          process.send('holding-draft');
          const released = path.join(root, 'release-draft');
          const wait = new Int32Array(new SharedArrayBuffer(4));
          const deadline = Date.now() + 5000;
          while (!fs.existsSync(released) && Date.now() < deadline)
            Atomics.wait(wait, 0, 0, 10);
          if (!fs.existsSync(released)) throw Error('fixture live draft timed out');
          return result;
        }
        process.stdout.write('fixture-fault=' + label + '\\n');
        process.kill(process.pid, 'SIGKILL');
        return result;
      };
    }
    wrap('mkdtempSync', 'draft', (prefix) => prefix.startsWith(root + '/.attention-directory-'));
    wrap('writeFileSync', 'intent', (file) =>
      typeof file === 'string' && file.startsWith(root + '/.attention-directory-') &&
      /^[0-9a-f-]{36}$/.test(path.basename(file)));
    wrap('linkSync', 'seed', (_from, to) => to === generation);
    wrap('renameSync', 'directory', (_from, to) => to === marker);
    wrap('linkSync', 'linked', (_from, to) => path.dirname(to) === marker);
    wrap('renameSync', 'generation', (_from, to) => to === generation);
    wrap('renameSync', 'before-generation', (_from, to) => to === generation, true);
    wrap('unlinkSync', 'entry', (file) => path.dirname(file) === marker);
    wrap('rmdirSync', 'rmdir', (file) => file === marker);
    syncBuiltinESMExports();
  `,
    { mode: 0o600 },
  );
  const results = [];
  for (const scenario of cases) {
    const directory = mkdtempSync(join(root, scenario.name + '-'));
    const marker = join(directory, 'attention-paused');
    const firewall = new AttentionFirewall('browser', { directory });
    if (scenario.before) assert.equal(attentionControl('pause', directory), true);
    const generationBefore = firewall.pauseGeneration();
    const observedBefore = readActivePause(directory);
    const result = runFault(directory, scenario);
    if (scenario.error) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp('fixture ' + scenario.error));
    } else {
      assert.equal(result.signal, 'SIGKILL', result.stderr);
      assert.match(result.stdout, new RegExp('fixture-fault=' + scenario.hook));
    }
    const pausedAfterFault = firewall.suspension() === 'suspended';
    assert.equal(pausedAfterFault, scenario.paused);
    if (scenario.name === 'removed-marker')
      assert.equal(firewall.admissionFence(generationBefore), 'paused during admission');
    const entriesAfterFault = existsSync(marker) ? readdirSync(marker).length : 0;
    const draftsAfterFault = countDrafts(directory);
    if (scenario.name === 'linked-reassertion' || scenario.name === 'removed-last-entry') {
      assert.throws(
        () => attentionControl('resume', directory, { expectedPause: observedBefore }),
        /pause changed/i,
      );
    }
    const observed = readActivePause(directory);
    const generationAfterFault = firewall.pauseGeneration();
    if (observed !== null) {
      assert.equal(attentionControl('resume', directory, { expectedPause: observed }), false);
      assert.equal(firewall.admissionFence(generationBefore), 'paused during admission');
    } else {
      assert.equal(attentionControl('resume', directory), false);
      assert.equal(firewall.pauseGeneration(), generationAfterFault);
    }
    const draftsAfterRecovery = countDrafts(directory);
    assert.equal(firewall.admissionFence(firewall.pauseGeneration()), undefined);
    if (requireCleanup) assert.equal(draftsAfterRecovery, 0, scenario.name);
    results.push({
      name: scenario.name,
      pausedAfterFault,
      entriesAfterFault,
      draftsAfterFault,
      draftsAfterRecovery,
      freshObservationAvailable: true,
    });
  }
  const directory = mkdtempSync(join(root, 'permission-'));
  attentionControl('pause', directory);
  const marker = join(directory, 'attention-paused');
  chmodSync(marker, 0o755);
  assert.throws(() => attentionControl('resume', directory), /unsafe attention pause directory/i);
  assert.equal(new AttentionFirewall('browser', { directory }).suspension(), 'suspended');
  chmodSync(marker, 0o700);
  assert.equal(attentionControl('resume', directory), false);
  await verifyLiveDraft(mkdtempSync(join(root, 'live-')));
  let newerPauseReportedAfterCleanup;
  if (requireCleanup) {
    assert.equal(attentionControl('pause', directory), true);
    const result = runFault(directory, { action: 'resume', hook: 'repause' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Background dispatch paused/);
    assert.equal(attentionControl('status', directory), true);
    assert.equal(attentionControl('resume', directory), false);
    newerPauseReportedAfterCleanup = true;
  }
  console.log(
    JSON.stringify({
      cases: results,
      unsafePermissionPreservedPause: true,
      liveDraftPreserved: true,
      unrelatedAndUnsafeDraftsPreserved: true,
      newerPauseReportedAfterCleanup,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
