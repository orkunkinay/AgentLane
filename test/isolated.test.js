import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureOrigin, launchIsolated } from '../src/platform/isolated.js';
test('isolated fixture grant is exact loopback with explicit port', () => {
  assert.equal(fixtureOrigin('http://127.0.0.1:9999'), 'http://127.0.0.1:9999');
  for (const value of [
    'http://localhost:9999',
    'http://127.0.0.1',
    'http://127.0.0.1:9999/x',
    'https://example.com',
  ])
    assert.throws(() => fixtureOrigin(value));
});
test('production launch refuses unsafe origins before browser creation', async () => {
  await assert.rejects(
    launchIsolated({ origin: 'http://127.0.0.1:9999', proxy: 'http://127.0.0.1:3128' }),
  );
});
