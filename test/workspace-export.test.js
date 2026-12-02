import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace.js';
import { exportRevision } from '../src/workspace-export.js';
test('export publishes one exact staged version and preserves existing files and links', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, 'source.md'),
    destination = join(dir, 'review.md');
  writeFileSync(original, 'original');
  const ws = new Workspace(join(dir, 'stage'), [original]);
  t.after(() => ws.close());
  ws.edit('source.md', 1, 'review');
  assert.throws(() => exportRevision(ws, 'source.md', 1, destination), /revision/);
  symlinkSync(original, join(dir, 'link'));
  for (const existing of [original, join(dir, 'link')])
    assert.throws(() => exportRevision(ws, 'source.md', 2, existing), { code: 'EEXIST' });
  exportRevision(ws, 'source.md', 2, destination);
  assert.equal(readFileSync(destination, 'utf8'), 'review');
  assert.equal(readFileSync(original, 'utf8'), 'original');
  assert.ok(!readdirSync(dir).some((p) => p.startsWith('.agentlane-export-')));
});
