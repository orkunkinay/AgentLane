import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const file = fileURLToPath(import.meta.url);
const exec = promisify(execFile);
const marker = 'attention-paused';
const generation = 'attention-last-pause';

function entries(path) {
  try {
    return readdirSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function deleteEntry(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function pause(directory) {
  const path = join(directory, marker);
  const previous = entries(path);
  const id = randomUUID();
  const staging = mkdtempSync(join(directory, '.pause-'));
  try {
    const token = join(staging, id);
    writeFileSync(token, '', { mode: 0o600 });
    // A regular generation file prevents a legacy rename from retiring a directory.
    const seed = join(staging, 'generation');
    writeFileSync(seed, randomUUID(), { mode: 0o600 });
    try {
      linkSync(seed, join(directory, generation));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    unlinkSync(seed);
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        renameSync(staging, path);
        return id;
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
      try {
        linkSync(token, join(path, id));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      for (const old of previous) deleteEntry(join(path, old));
      return id;
    }
    throw Error('The test exceeded its bounded pause retries.');
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

function resume(directory, beforeRemove) {
  const path = join(directory, marker);
  const selected = entries(path);
  const draft = join(directory, '.generation-' + randomUUID());
  writeFileSync(draft, randomUUID(), { mode: 0o600 });
  renameSync(draft, join(directory, generation));
  for (const id of selected) deleteEntry(join(path, id));
  beforeRemove();
  try {
    rmdirSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
  }
}

function nestedPause(directory) {
  const result = spawnSync(process.execPath, [file, 'pause', directory], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
}

const [, , command, directory, fault] = process.argv;
if (command === 'pause') pause(directory);
else if (command === 'resume') {
  resume(directory, () => {
    if (!fault) return;
    nestedPause(directory);
    if (fault === 'kill') process.kill(process.pid, 'SIGKILL');
  });
} else {
  const root = mkdtempSync(join(tmpdir(), 'al-pause-dir-prototype-'));
  try {
    const path = join(root, marker);
    const scenarios = [];
    for (const crash of [false, true]) {
      pause(root);
      const res = spawnSync(
        process.execPath,
        [file, 'resume', root, crash ? 'kill' : 'interleave'],
        { encoding: 'utf8', timeout: 7000 },
      );
      if (crash) assert.equal(res.signal, 'SIGKILL', res.stderr);
      else assert.equal(res.status, 0, res.stderr);
      assert(existsSync(path));
      assert.equal(entries(path).length, 1);
      // An already-running legacy reader checks only the ordinary marker path.
      assert.throws(() => renameSync(path, join(root, generation)), { code: 'ENOTDIR' });
      resume(root, () => {});
      assert(!existsSync(path));
      scenarios.push({
        crash,
        legacyMarkerPreserved: true,
        legacyRenameRefused: true,
        freshResumeVerified: true,
      });
    }
    await Promise.all(
      Array.from({ length: 8 }, () => exec(process.execPath, [file, 'pause', root])),
    );
    const concurrentTokens = entries(path).length;
    assert(concurrentTokens >= 1 && concurrentTokens <= 8);
    for (let i = 0; i < 100; i++) pause(root);
    const tokensAfterSequentialPauses = entries(path).length;
    assert.equal(tokensAfterSequentialPauses, 1);
    resume(root, () => {});
    assert(!existsSync(path));
    console.log(JSON.stringify({ scenarios, concurrentTokens, tokensAfterSequentialPauses }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
