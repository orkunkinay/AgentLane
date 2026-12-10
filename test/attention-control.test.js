import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  attentionControl,
  pauseGenerationFile,
  pauseMarker,
  readActivePause,
  readPauseGeneration,
} from '../src/attention-control.js';
import { AttentionFirewall } from '../src/attention-firewall.js';

test('resume retires a pause atomically and fresh work can use the new generation', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-pause-generation-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const firewall = new AttentionFirewall('browser', { directory });
  assert.equal(readPauseGeneration(directory), null);
  assert.equal(attentionControl('pause', directory), true);
  const original = readActivePause(directory);
  assert.equal(attentionControl('pause', directory), true);
  const replacement = readActivePause(directory);
  assert.notEqual(replacement, original);
  assert.throws(
    () => attentionControl('resume', directory, { expectedPause: original }),
    (error) => error.details?.code === 'ATTENTION_PAUSE_CHANGED',
  );
  assert.equal(firewall.admissionFence(null), 'suspended');
  assert.equal(attentionControl('resume', directory, { expectedPause: replacement }), false);
  const first = readPauseGeneration(directory);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(firewall.admissionFence(null), 'paused during admission');
  assert.equal(firewall.admissionFence(first), undefined);
  assert.equal(attentionControl('resume', directory), false);
  assert.equal(readPauseGeneration(directory), first);
  attentionControl('pause', directory);
  attentionControl('resume', directory);
  assert.notEqual(readPauseGeneration(directory), first);
  assert.equal(firewall.admissionFence(first), 'paused during admission');
});

test('an older empty marker is retired and unsafe generation paths fail closed', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-legacy-pause-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, pauseMarker), '', { mode: 0o600 });
  assert.equal(attentionControl('status', directory), true);
  assert.equal(attentionControl('resume', directory), false);
  const generation = readPauseGeneration(directory);
  assert.match(generation, /^legacy:/);
  const name = join(directory, pauseGenerationFile);
  rmSync(name);
  const target = join(directory, 'outside-marker');
  writeFileSync(target, 'fixture', { mode: 0o600 });
  symlinkSync(target, name);
  assert.equal(
    new AttentionFirewall('terminal', { directory }).admissionFence(generation),
    'unavailable',
  );
});

test('a symlink cannot substitute the attention controller lock', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-attention-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'other-file');
  writeFileSync(path, 'fixture', { mode: 0o600 });
  symlinkSync(path, join(directory, 'attention-control.sqlite'));
  assert.equal(attentionControl('pause', directory), true);
  assert.throws(() => attentionControl('resume', directory), /unsafe attention control lock/i);
  assert.equal(attentionControl('status', directory), true);
});

test('an active legacy file stays in that format until handback', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-attention-legacy-file-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const marker = join(directory, pauseMarker);
  writeFileSync(marker, '', { mode: 0o600 });
  const initial = readActivePause(directory);
  assert.equal(attentionControl('pause', directory), true);
  assert(lstatSync(marker).isFile());
  assert.throws(
    () => attentionControl('resume', directory, { expectedPause: initial }),
    /pause changed/i,
  );
  assert.equal(attentionControl('resume', directory), false);
  assert.equal(attentionControl('pause', directory), true);
  assert(lstatSync(marker).isDirectory());
});

test('pause directory entries must be private token files', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-attention-directory-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(attentionControl('pause', directory), true);
  const marker = join(directory, pauseMarker);
  const [token] = readdirSync(marker);
  const path = join(marker, token);
  rmSync(path);
  symlinkSync(join(directory, pauseGenerationFile), path);
  assert.throws(() => readActivePause(directory), /unsafe attention pause entry/i);
  assert.throws(() => attentionControl('resume', directory), /unsafe attention pause entry/i);
  assert(lstatSync(path).isSymbolicLink());
  assert.equal(attentionControl('status', directory), true);
});

test('concurrent pause publishers preserve the marker and reassertion retires older entries', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'al-attention-directory-pressure-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = promisify(execFile);
  const replies = await Promise.all(
    Array.from({ length: 8 }, () =>
      run(process.execPath, ['scripts/attention.mjs', 'pause'], {
        env: { ...process.env, AGENTLANE_STATE_DIR: directory },
        timeout: 6000,
      }),
    ),
  );
  for (const { stdout } of replies) assert.match(stdout, /Background dispatch paused/);
  const marker = join(directory, pauseMarker);
  const count = readdirSync(marker).length;
  assert(count >= 1 && count <= replies.length);
  for (let i = 0; i < 100; i++) assert.equal(attentionControl('pause', directory), true);
  assert.equal(readdirSync(marker).length, 1);
  assert.equal(attentionControl('resume', directory), false);
});

test('emergency pause survives a stuck controller and competing resume', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/emergency-pause-lockout.mjs', '--require-pause'],
    { encoding: 'utf8', timeout: 15000 },
  );
  const report = JSON.parse(output);
  assert.equal(report.pausedWhileLockHeld, true);
  assert.equal(report.pauseSurvivedControllerDeath, true);
  assert.equal(report.duringReceipt.newerPauseSurvived, true);
});

test('directory pause recovery preserves live drafts and cleans after controller crashes', () => {
  const output = execFileSync(
    process.execPath,
    ['experiments/attention-directory-crash-recovery.mjs', '--require-cleanup'],
    { encoding: 'utf8', timeout: 20000 },
  );
  const report = JSON.parse(output);
  assert.equal(report.liveDraftPreserved, true);
  assert.equal(report.unrelatedAndUnsafeDraftsPreserved, true);
  assert.equal(report.newerPauseReportedAfterCleanup, true);
  assert(report.cases.every(({ draftsAfterRecovery }) => draftsAfterRecovery === 0));
});
