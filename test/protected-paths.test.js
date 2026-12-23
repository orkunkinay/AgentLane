import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, copyFile, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { protectedFolder, protectedPathAdvisory } from '../scripts/protected-paths.mjs';
const run = promisify(execFile);

test('protected-folder advisories compare exact home components and stay inactive elsewhere', async () => {
  const options = { platform: 'darwin', home: '/fixture/home', canonicalize: async (path) => path };
  for (const folder of ['Desktop', 'Documents', 'Downloads'])
    assert.equal(await protectedFolder('/fixture/home/' + folder + '/code/node', options), folder);
  for (const path of [
    '/fixture/home/Desktop-copy/node',
    '/fixture/other/Desktop/node',
    '/fixture/home/Developer/node',
    '/fixture/home/Desktop/../Developer/node',
  ])
    assert.equal(await protectedFolder(path, options), null);
  assert.equal(
    await protectedFolder('/fixture/home/Desktop/node', { ...options, platform: 'linux' }),
    null,
  );
  assert.equal(
    await protectedFolder('/fixture/home/Desktop/node', { ...options, platform: 'win32' }),
    null,
  );
  assert.equal(await protectedFolder(undefined, options), null);
  const message = await protectedPathAdvisory(
    [
      { role: 'node', path: '/fixture/home/Desktop/private-node' },
      { role: 'source', path: '/fixture/home/Documents/private-source' },
    ],
    options,
  );
  assert.match(message, /Node runtime/);
  assert.match(message, /registered source target/);
  assert.match(message, /~\/Developer\/AgentLane/);
  assert(!message.includes('/fixture/home'));
  assert(!message.includes('private-node'));
  assert(!message.includes('private-source'));
});

test('existing aliases and missing launcher targets resolve without inspecting file contents', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-protected-paths-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  await mkdir(join(home, 'Desktop'), { recursive: true });
  await mkdir(join(home, 'Developer'));
  await writeFile(join(home, 'Desktop/node'), 'SYNTHETIC_DO_NOT_READ_CONTENT');
  await symlink(join(home, 'Desktop'), join(home, 'Developer/alias'));
  const options = { platform: 'darwin', home };
  assert.equal(await protectedFolder(join(home, 'Developer/alias/node'), options), 'Desktop');
  assert.equal(
    await protectedFolder(join(home, 'Developer/alias/not-yet-created'), options),
    'Desktop',
  );
  const homeAlias = join(root, 'home-alias');
  await symlink(home, homeAlias);
  assert.equal(
    await protectedFolder(join(home, 'Desktop/node'), { ...options, home: homeAlias }),
    'Desktop',
  );
  assert.equal(
    await protectedFolder(join(home, 'Developer/node'), {
      ...options,
      canonicalize: async () => {
        throw Object.assign(Error('unavailable'), { code: 'EACCES' });
      },
    }),
    null,
  );
});

test(
  'synthetic protected checkout warns during install and doctor remains advisory',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'al-protected-install-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const checkout = join(home, 'Desktop/private-checkout');
    await mkdir(join(checkout, 'scripts'), { recursive: true });
    await mkdir(join(checkout, 'src'));
    for (const name of [
      'install-host.mjs',
      'host-paths.mjs',
      'protected-paths.mjs',
      'native-launcher.mjs',
    ])
      await copyFile('scripts/' + name, join(checkout, 'scripts', name));
    await writeFile(join(checkout, 'src/native-host.js'), '// Synthetic installation target');
    const state = join(home, 'state'),
      hosts = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts');
    const env = { ...process.env, HOME: home, AGENTLANE_STATE_DIR: state };
    const installed = await run(
      process.execPath,
      ['scripts/install-host.mjs', 'a'.repeat(32), hosts],
      { cwd: checkout, env },
    );
    assert.match(installed.stderr, /macOS startup advisory/);
    assert(!installed.stderr.includes(home));
    assert(!installed.stderr.includes(checkout));
    assert.equal((await stat(join(state, 'native-host'))).mode & 0o777, 0o700);
    assert.equal((await stat(join(hosts, 'org.agentlane.browser.json'))).mode & 0o777, 0o600);
    assert.equal(
      await readFile(join(checkout, 'src/native-host.js'), 'utf8'),
      '// Synthetic installation target',
    );
    const diagnosed = await run(process.execPath, [resolve('scripts/doctor.mjs')], { env });
    const advisory = diagnosed.stdout
      .split('\n')
      .find((line) => line.includes('macOS startup advisory'));
    assert(advisory);
    assert(!advisory.includes(home));
    assert(!advisory.includes(checkout));
    assert.doesNotMatch(diagnosed.stdout, /FAIL/);
  },
);
