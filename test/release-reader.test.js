import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  archiveMembers,
  archiveReaderAvailable,
  verifyArchive,
} from '../scripts/archive-reader.mjs';

const python = process.env.AGENTLANE_ARCHIVE_PYTHON || '/usr/bin/python3';
const collect = async (path) => {
  const result = [];
  for await (const member of archiveMembers(path)) result.push(member);
  return result;
};
const available = archiveReaderAvailable();
async function fixture(t, spec) {
  const root = await mkdtemp(join(tmpdir(), 'al-reader-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'fixture.zip');
  execFileSync(
    python,
    [
      '-I',
      '-S',
      '-B',
      '-c',
      `import zipfile,stat,sys,json,warnings
warnings.simplefilter('ignore')
spec=json.loads(sys.argv[2])
with zipfile.ZipFile(sys.argv[1],'w',compression=zipfile.ZIP_DEFLATED) as z:
 for item in spec:
  info=zipfile.ZipInfo(item['name']);info.create_system=3;info.compress_type=zipfile.ZIP_STORED if item.get('stored') else zipfile.ZIP_DEFLATED
  info.external_attr=(item.get('mode',stat.S_IFREG|0o600))<<16
  z.writestr(info, b'x'*item['size'] if 'size' in item else item.get('text','fixture').encode())`,
      path,
      JSON.stringify(spec),
    ],
    { stdio: 'pipe' },
  );
  return path;
}

test(
  'bounded reader preserves literal member bytes, order and inventory digests',
  { skip: !available },
  async (t) => {
    const path = await fixture(t, [
      { name: 'space ü/$literal;.txt', text: 'alpha' },
      { name: 'second', text: 'beta' },
    ]);
    const members = await collect(path);
    assert.deepEqual(
      members.map((x) => [x.name, x.bytes.toString()]),
      [
        ['space ü/$literal;.txt', 'alpha'],
        ['second', 'beta'],
      ],
    );
    const inventory = members.map((x) => ({
      path: x.name,
      bytes: x.bytes.length,
      sha256: createHash('sha256').update(x.bytes).digest('hex'),
    }));
    await verifyArchive(path, inventory);
    await assert.rejects(verifyArchive(path, inventory.toReversed()), /members differ/);
    await assert.rejects(verifyArchive(path, inventory.slice(0, 1)), /members differ/);
    await assert.rejects(
      verifyArchive(path, [...inventory, { ...inventory[0], path: 'missing' }]),
      /members differ/,
    );
    await assert.rejects(
      verifyArchive(
        path,
        inventory.map((x) => ({ ...x, sha256: '0'.repeat(64) })),
      ),
      /digest differs/,
    );
    const link = path + '.link';
    await symlink(path, link);
    await assert.rejects(collect(link));
  },
);

test(
  'reader rejects unsafe names, special members, duplicates and resource excess',
  { skip: !available },
  async (t) => {
    const specs = [
      [],
      ['../outside'],
      ['/absolute'],
      ['C:drive'],
      ['a\\b'],
      ['a//b'],
      ['a/./b'],
      ['-option'],
      ['a*'],
      ['a?'],
      ['a[1]'],
      ['a\n'],
      ['duplicate', 'duplicate'],
      ['directory/'],
    ].map((names) => names.map((name) => ({ name })));
    specs.push(
      [{ name: 'link', mode: 0o120777 }],
      [{ name: 'fifo', mode: 0o010600 }],
      [{ name: 'large', size: 17 * 1024 * 1024 }],
      Array.from({ length: 4097 }, (_, i) => ({ name: 'n' + i })),
      Array.from({ length: 9 }, (_, i) => ({ name: 'large' + i, size: 16 * 1024 * 1024 })),
    );
    for (const spec of specs)
      await assert.rejects(
        collect(await fixture(t, spec)),
        /^Error: Cannot read archive member within scan bounds$/,
      );
  },
);

test(
  'reader rejects damaged, encrypted and oversized input without content diagnostics',
  { skip: !available },
  async (t) => {
    const path = await fixture(t, [{ name: 'safe', text: 'payload' }]);
    const original = await readFile(path);
    const corrupt = await fixture(t, [
      { name: 'crc', text: 'uniquely-marked-payload', stored: true },
    ]);
    const raw = await readFile(corrupt);
    raw[raw.indexOf(Buffer.from('uniquely-marked-payload'))] ^= 1;
    await writeFile(corrupt, raw);
    await assert.rejects(collect(corrupt));
    const nul = await fixture(t, [{ name: 'a~b' }]);
    await writeFile(
      nul,
      Buffer.from((await readFile(nul)).toString('latin1').replaceAll('a~b', 'a\0b'), 'latin1'),
    );
    await assert.rejects(collect(nul));
    await writeFile(path, original.subarray(0, original.length - 12));
    await assert.rejects(collect(path));
    await writeFile(path, Buffer.alloc(16 * 1024 * 1024 + 1));
    await assert.rejects(collect(path));
    const root = join(path, '..');
    await writeFile(join(root, 'encrypted.txt'), 'synthetic');
    const encrypted = join(root, 'encrypted.zip');
    execFileSync('zip', ['-q', '-P', 'synthetic-fixture', encrypted, 'encrypted.txt'], {
      cwd: root,
      stdio: 'pipe',
    });
    await assert.rejects(collect(encrypted));
  },
);

test('imports remain usable without an archive interpreter and explicit verification fails closed', async () => {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `await import('./scripts/release-artifacts.mjs');const {scanArchive}=await import('./scripts/release-check.mjs');try{await scanArchive('/nonexistent.zip');process.exit(2)}catch(e){if(e.message!=='Cannot read archive member within scan bounds')process.exit(3)}`,
    ],
    {
      env: { ...process.env, AGENTLANE_ARCHIVE_PYTHON: '/nonexistent-agentlane-python' },
      stdio: 'pipe',
    },
  );
});

test(
  'rejecting an early ZIP member closes a paused reader even with a large unread tail',
  { skip: !available, timeout: 10000 },
  async (t) => {
    const path = await fixture(t, [
      { name: 'first', text: 'one' },
      { name: 'tail', size: 4 * 1024 * 1024 },
    ]);
    for (const mode of ['stop', 'reject']) {
      const reader = archiveMembers(path);
      assert.equal((await reader.next()).value.name, 'first');
      // Allow enough unread data to fill the pipe while the caller validates.
      await new Promise((done) => setTimeout(done, 120));
      if (mode === 'stop') assert.equal((await reader.return()).done, true);
      else await assert.rejects(reader.throw(Error('fixture mismatch')), /within scan bounds/);
    }
    await assert.rejects(
      verifyArchive(path, [{ path: 'stale', bytes: 3, sha256: '0'.repeat(64) }]),
      /members differ/,
    );
  },
);
