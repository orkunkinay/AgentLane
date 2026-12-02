import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { grantCapture, consumeCapture } from '../src/native-grant.js';
test('capture grants are single use, target-bound and expire', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'capture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'permit'),
    target = ['123', '12-34', '56'];
  grantCapture(path, target);
  assert.throws(() => grantCapture(path, target), /EEXIST/);
  assert.throws(() => consumeCapture(path, ['124', ...target.slice(1)]), /another window/);
  consumeCapture(path, target);
  assert.throws(() => consumeCapture(path, target), /EEXIST/);
  const expired = join(dir, 'expired');
  writeFileSync(
    expired,
    JSON.stringify({
      kind: 'agentlane-window-capture',
      nonce: 'fixture',
      target,
      expires: Date.now() - 1,
    }),
    { mode: 0o600 },
  );
  assert.throws(() => consumeCapture(expired, target), /expired/);
});
