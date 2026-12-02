import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace.js';

test('concurrent workspace connections fence stale edits and recover committed versions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lane-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'example.txt'),
    dir = join(root, 'state');
  writeFileSync(source, 'initial');
  const a = new Workspace(dir, [source]),
    b = new Workspace(dir);
  assert.equal(b.read('example.txt').version, 1);
  assert.equal(a.edit('example.txt', 1, 'changed').version, 2);
  assert.throws(() => b.edit('example.txt', 1, 'stale'), /version/);
  assert.throws(() => b.edit('example.txt', 2, 'x'.repeat(65537)), /bytes/);
  a.close();
  b.close();
  const resumed = new Workspace(dir);
  assert.equal(resumed.changes('example.txt').original, 'initial');
  assert.equal(resumed.read('example.txt').body, 'changed');
  assert.equal(readFileSync(source, 'utf8'), 'initial');
  assert.throws(() => resumed.read(source), /Unknown/);
  resumed.close();
  symlinkSync(source, join(root, 'link'));
  assert.throws(() => new Workspace(join(root, 'second'), [join(root, 'link')]));
});
