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

test('CycloneDX includes every locked dependency with package identity and SHA512', async () => {
  const { cycloneDx } = await import('../scripts/release-artifacts.mjs');
  const { readFile } = await import('node:fs/promises');
  const lock = JSON.parse(await readFile('package-lock.json'));
  const bom = cycloneDx(lock);
  assert.equal(bom.bomFormat, 'CycloneDX');
  assert.equal(bom.specVersion, '1.6');
  assert.equal(bom.components.length, Object.keys(lock.packages).length - 1);
  assert.equal(new Set(bom.components.map((c) => c['bom-ref'])).size, bom.components.length);
  assert(
    bom.components.every(
      (c) => c.hashes[0].content.length === 128 && c.purl.startsWith('pkg:npm/'),
    ),
  );
});

test('source distribution includes validation, site and type fixtures without ignored private roots', async () => {
  const { releasePath } = await import('../scripts/release-artifacts.mjs');
  for (const path of [
    'test/types/sdk.ts',
    '.github/workflows/test.yml',
    'experiments/benchmark/rig.mjs',
    'docs/EVIDENCE.md',
    'assets/style.css',
    'privacy/index.html',
    'index.html',
    '.prettierrc.json',
    'tsconfig.sdk.json',
    'examples/collect.mjs',
  ])
    assert(releasePath(path), path);
  for (const path of [
    '.env',
    'artifacts/private.png',
    'node_modules/key',
    'profile/Cookies',
    '.git/config',
  ])
    assert(!releasePath(path), path);
});
