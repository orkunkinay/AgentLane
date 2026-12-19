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

test('document path grants reject queries fragments encodings and normalization', async () => {
  const { documentPaths } = await import('../src/platform/isolated.js');
  const permit = documentPaths('https://public.org', ['/catalog']);
  assert(permit('https://public.org/catalog'));
  for (const suffix of ['/catalog?x=1', '/catalog#x', '/other'])
    assert(!permit('https://public.org' + suffix));
  for (const path of ['/a/../catalog', '/%63atalog', '//public.org/catalog', '/catalog?x=1'])
    assert.throws(() => documentPaths('https://public.org', [path]));
});
