import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  assert.throws(() => attentionControl('pause', directory), /unsafe attention control lock/i);
  assert.equal(readActivePause(directory), null);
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
