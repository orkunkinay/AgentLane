import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { previewSite, sitePaths } from '../scripts/site.mjs';

test('preview serves only reviewed public bytes through a loopback host', async (t) => {
  const server = await previewSite();
  t.after(() => server.close());
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const base = 'http://127.0.0.1:' + port;
  for (const path of sitePaths.filter((p) => p !== '.nojekyll')) {
    const response = await fetch(base + '/' + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(path));
  }
  for (const path of ['/', '/docs', '/privacy/', '/assets/style.css?v=12']) {
    const head = await fetch(base + path, { method: 'HEAD' });
    assert.equal(head.status, 200, path);
    assert.equal(await head.text(), '');
  }
  for (const path of [
    '/.git/config',
    '/.env',
    '/artifacts/',
    '/assets/',
    '/node_modules',
    '/README.md',
    '/docs/platform/inventory.json',
    '/assets/%2f..%2f.env',
    '/scripts/site.mjs',
    '/extension/manifest.json',
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), '');
  }
  const otherHost = await new Promise((resolve, reject) => {
    get(base, { headers: { Host: 'fixture.invalid:' + port } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).once('error', reject);
  });
  assert.equal(otherHost, 403);
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
});
test('a link cannot substitute local content for a public file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'al-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const privateFile = join(directory, 'fixture');
  const first = join(directory, sitePaths[0]);
  await writeFile(privateFile, 'synthetic');
  await symlink(privateFile, first);
  await assert.rejects(previewSite({ directory }), /regular files/);
  await rm(first);
  await link(privateFile, first);
  await assert.rejects(previewSite({ directory }), /Invalid public asset/);
});
