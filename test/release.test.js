import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseCheck, scanSecret } from '../scripts/release-check.mjs';
test('release source dependencies and credential markers are checked', async () => {
  const result = await releaseCheck();
  assert(result.components.length > 0);
  assert(scanSecret('-----BEGIN ' + 'PRIVATE KEY-----'));
  assert(scanSecret('ghp_' + 'x'.repeat(36)));
  assert(!scanSecret('documentation uses a configured provider key'));
});
