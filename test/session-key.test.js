import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, chmod, symlink, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionKey, readSessionKey } from '../src/session-key.js';
test('session capabilities are exclusive, private, bounded and reject symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-key-'));
  try {
    const path = join(dir, 'client.json');
    await createSessionKey(path);
    const token = await readSessionKey(path);
    assert.match(token, /^[0-9a-f]{64}$/);
    await assert.rejects(createSessionKey(path), /exist/i);
    await symlink(path, join(dir, 'link'));
    await assert.rejects(readSessionKey(join(dir, 'link')));
    await chmod(path, 0o644);
    await assert.rejects(readSessionKey(path), /owner-only/);
    assert((await readFile(path, 'utf8')).includes(token));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a named pipe cannot stall session negotiation while waiting for a writer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'al-fifo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'pipe');
  const run = promisify(execFile);
  await run('mkfifo', ['-m', '600', path]);
  // A blocking open without a writer could leave the whole suite waiting on libuv.
  const child = await run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {readSessionKey} from ${JSON.stringify(new URL('../src/session-key.js', import.meta.url).href)};
     await readSessionKey(process.argv[1]).catch(error => console.log(error.message));`,
      path,
    ],
    { timeout: 5000, killSignal: 'SIGKILL' },
  );
  assert.match(child.stdout, /owner-only regular file/);
});

test('session key bounds and the token type are checked before returning credentials', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'al-bounds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'session');
  const token = 'a'.repeat(64);
  const content = JSON.stringify({ schema: 1, token });
  await writeFile(path, content.padEnd(1024), { mode: 0o600 });
  assert.equal(await readSessionKey(path), token);
  await writeFile(path, content.padEnd(1025));
  await assert.rejects(readSessionKey(path), /owner-only regular file/);
  await writeFile(path, JSON.stringify({ schema: 1, token: [token] }));
  await assert.rejects(readSessionKey(path), /Invalid session capability file/);
  await writeFile(path, 'private-value');
  await assert.rejects(readSessionKey(path), { message: 'Invalid session capability file.' });
});
