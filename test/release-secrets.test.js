import test from 'node:test';
import { archiveReaderAvailable } from '../scripts/archive-reader.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir, copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import {
  scanSecret,
  secretFindings,
  scanReleaseBytes,
  scanArchive,
  releaseCheck,
} from '../scripts/release-check.mjs';
const synthetic = () => 'ghp_' + 'aBcD1234'.repeat(5);

test('offline scanner recognizes credentials and encoded forms without returning their content', () => {
  const markers = [
    synthetic(),
    'github_pat_' + 'a'.repeat(70),
    'ASIA' + 'A'.repeat(16),
    'sk-ant-api03-' + 'a'.repeat(40),
    'xoxb-' + '12-ab'.repeat(8),
    'glpat-' + 'x'.repeat(24),
    'npm_' + 'a'.repeat(36),
    'AIza' + 'x'.repeat(35),
    '-----BEGIN ' + 'ENCRYPTED PRIVATE KEY-----',
    'eyJ' + 'a'.repeat(20) + '.eyJ' + 'b'.repeat(20) + '.' + 'c'.repeat(24),
  ];
  for (const marker of markers) {
    assert(scanSecret(marker));
    assert(!JSON.stringify(secretFindings(marker)).includes(marker));
  }
  assert(scanSecret('"' + Buffer.from(synthetic()).toString('base64') + '"'));
  assert(scanSecret('\\u0067' + synthetic().slice(1)));
  assert(scanSecret('api_key = "' + 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk' + '"'));
  assert(!scanSecret('api_key = "' + 'x'.repeat(40) + '"'));
  assert(!scanSecret('Use process.env.PROVIDER_KEY and keep keys outside the checkout.'));
  assert.throws(
    () => scanReleaseBytes(gzipSync(synthetic()), 'fixture.gz'),
    (error) => error.message.includes('github-token') && !error.message.includes(synthetic()),
  );
});

test(
  'archive scan examines member bytes and compressed evidence without extracting files',
  { skip: !archiveReaderAvailable() },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'al-secret-zip-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'fixture.txt'), 'Safe synthetic fixture');
    const zip = join(root, 'fixture.zip');
    const build = () => {
      execFileSync('zip', ['-q', zip, 'fixture.txt'], { cwd: root });
    };
    build();
    assert.equal((await scanArchive(zip)).filesScanned, 1);
    await writeFile(join(root, 'fixture.txt'), synthetic());
    build();
    await assert.rejects(
      () => scanArchive(zip),
      (error) => !error.message.includes(synthetic()),
    );
    await writeFile(join(root, 'fixture.txt'), 'Safe fixture');
    await writeFile(join(root, 'evidence.gz'), gzipSync(synthetic()));
    execFileSync('zip', ['-q', zip, 'fixture.txt', 'evidence.gz'], { cwd: root });
    await assert.rejects(() => scanArchive(zip));
  },
);

test('source gate checks documentation and workflow data outside runtime source', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-secret-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['extension', 'docs', '.github/workflows'])
    await mkdir(join(root, dir), { recursive: true });
  for (const name of ['package.json', 'package-lock.json', 'extension/manifest.json'])
    await copyFile(name, join(root, name));
  await writeFile(join(root, 'docs/guide.md'), synthetic());
  await assert.rejects(releaseCheck(root), (error) => !error.message.includes(synthetic()));
  await writeFile(join(root, 'docs/guide.md'), 'Safe guide');
  await writeFile(join(root, '.github/workflows/fixture.yml'), synthetic());
  await assert.rejects(releaseCheck(root));
});

test(
  'archive bounds fail without echoing member contents',
  { skip: !archiveReaderAvailable() },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'al-secret-bounds-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'oversized.txt'), Buffer.alloc(17 * 1024 * 1024, 120));
    const archive = join(root, 'fixture.zip');
    execFileSync('zip', ['-q', archive, 'oversized.txt'], { cwd: root });
    await assert.rejects(
      () => scanArchive(archive),
      (error) =>
        error.message === 'Cannot read archive member within scan bounds' &&
        !error.stdout &&
        !error.output,
    );
  },
);
