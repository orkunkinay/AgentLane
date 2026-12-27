import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { nativeLauncher } from '../scripts/native-launcher.mjs';
const exec = promisify(execFile);
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'al-doctor-install-'));
  const state = join(home, 'state');
  const hosts = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts');
  await mkdir(hosts, { recursive: true });
  await mkdir(state, { mode: 0o700 });
  t.after(() => rm(home, { recursive: true, force: true }));
  return {
    home,
    state,
    hosts,
    manifest: join(hosts, 'org.agentlane.browser.json'),
    async doctor() {
      return exec(process.execPath, [resolve('scripts/doctor.mjs')], {
        timeout: 3000,
        env: { HOME: home, PATH: process.env.PATH, AGENTLANE_STATE_DIR: state },
      }).catch((error) => {
        assert.equal(error.code, 1);
        return error;
      });
    },
  };
}
test('doctor rejects null and invalid manifest fields without crashing or exposing field contents', async (t) => {
  const f = await fixture(t);
  for (const manifest of [null, { name: 'PRIVATE_MARKER', type: 'wrong', path: [] }]) {
    await writeFile(f.manifest, JSON.stringify(manifest));
    const result = await f.doctor();
    assert.match(result.stdout, /manifest must be a JSON object|launcher path must be absolute/);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_MARKER|TypeError/);
  }
});
test('doctor refuses FIFO and linked launcher reads and leaves them intact', async (t) => {
  const f = await fixture(t);
  const fifo = join(f.home, 'fifo');
  await exec('mkfifo', [fifo]);
  await chmod(fifo, 0o700);
  const link = join(f.home, 'link');
  await symlink(fifo, link);
  for (const path of [fifo, link]) {
    await writeFile(
      f.manifest,
      JSON.stringify({
        name: 'org.agentlane.browser',
        type: 'stdio',
        path,
        allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
      }),
    );
    assert.match(
      (await f.doctor()).stdout,
      /launcher is unreadable or is not a bounded regular file/,
    );
  }
});
test('socket acceptance does not claim extension readiness or profile identity', async (t) => {
  const f = await fixture(t);
  const socket = join(f.state, 'browser.sock');
  const server = net.createServer((peer) => peer.end());
  await new Promise((done) => server.listen(socket, done));
  await chmod(socket, 0o600);
  t.after(() => new Promise((done) => server.close(done)));
  const report = (await f.doctor()).stdout;
  assert.match(report, /extension readiness and profile identity are unverified/);
  assert.doesNotMatch(report, /Chrome has connected the extension/);
});

test('doctor rejects a regular file or symlink at the bridge socket without modifying it', async (t) => {
  const f = await fixture(t);
  const target = join(f.home, 'private-fixture');
  const socket = join(f.state, 'browser.sock');
  await writeFile(target, 'PRIVATE_SOCKET_MARKER', { mode: 0o600 });
  await symlink(target, socket);
  const report = (await f.doctor()).stdout;
  assert.match(report, /bridge socket has unexpected type, ownership or permissions/);
  assert.doesNotMatch(report, /PRIVATE_SOCKET_MARKER|bridge is running/);
});

test('doctor decodes generated launcher paths with apostrophes without executing shell text', async (t) => {
  const f = await fixture(t);
  const source = join(f.home, "source's file.js");
  const launcher = join(f.home, 'launcher');
  await writeFile(source, 'synthetic');
  await writeFile(launcher, nativeLauncher(f.state, process.execPath, source), { mode: 0o700 });
  await writeFile(
    f.manifest,
    JSON.stringify({
      name: 'org.agentlane.browser',
      type: 'stdio',
      path: launcher,
      allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
    }),
  );
  const result = await f.doctor();
  assert.doesNotMatch(
    result.stdout,
    /is missing|recorded Node.*is gone|state directory could not be verified/,
  );
  assert.match(result.stdout, /launcher .* is executable/);
});

test('doctor identifies a different pinned bridge without treating another profile as broken', async (t) => {
  const f = await fixture(t);
  const source = join(f.home, 'source.js');
  const launcher = join(f.home, 'launcher');
  await writeFile(source, 'synthetic');
  await writeFile(launcher, nativeLauncher(join(f.home, 'other-state'), process.execPath, source), {
    mode: 0o700,
  });
  await writeFile(
    f.manifest,
    JSON.stringify({
      name: 'org.agentlane.browser',
      type: 'stdio',
      path: launcher,
      allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
    }),
  );
  assert.match(
    (await f.doctor()).stdout,
    /different state directory.*readiness is not checked here/,
  );
});

test('doctor rejects nested origin arrays without coercing them into an extension origin', async (t) => {
  const f = await fixture(t);
  await writeFile(
    f.manifest,
    JSON.stringify({
      name: 'org.agentlane.browser',
      type: 'stdio',
      path: process.execPath,
      allowed_origins: [['chrome-extension://' + 'a'.repeat(32) + '/']],
    }),
  );
  const report = (await f.doctor()).stdout;
  assert.match(report, /allowed_origins is not exactly one extension ID/);
  assert.doesNotMatch(report, /allows only chrome-extension/);
});

for (const kind of ['symlink', 'shared']) {
  test('doctor does not probe a socket below a ' + kind + ' state directory', async (t) => {
    const f = await fixture(t);
    const backing = join(f.home, 'backing');
    await mkdir(backing, { mode: 0o700 });
    await rm(f.state, { recursive: true });
    if (kind === 'symlink') await symlink(backing, f.state);
    else await mkdir(f.state, { mode: 0o755 });
    const socket = join(kind === 'symlink' ? backing : f.state, 'browser.sock');
    let connections = 0;
    const server = net.createServer((peer) => {
      connections++;
      peer.end();
    });
    await new Promise((done) => server.listen(socket, done));
    await chmod(socket, 0o600);
    t.after(() => new Promise((done) => server.close(done)));
    const report = (await f.doctor()).stdout;
    assert.equal(connections, 0);
    assert.match(report, /bridge probe skipped because the state directory is missing or unsafe/);
  });
}

for (const defect of ['source directory', 'source FIFO', 'Node directory']) {
  test('doctor reports unusable generated launcher with ' + defect, async (t) => {
    if (process.platform !== 'darwin') return t.skip('Personal install diagnosis requires macOS');
    const f = await fixture(t);
    const source = join(f.home, 'source.js');
    const node = defect === 'Node directory' ? join(f.home, 'node-directory') : process.execPath;
    if (defect === 'source directory') await mkdir(source);
    else if (defect === 'source FIFO') await exec('mkfifo', [source]);
    else {
      await mkdir(node);
      await writeFile(source, 'throw Error("This source must never execute");');
    }
    const launcher = join(f.home, 'launcher');
    await writeFile(launcher, nativeLauncher(f.state, node, source), { mode: 0o700 });
    await writeFile(
      f.manifest,
      JSON.stringify({
        name: 'org.agentlane.browser',
        type: 'stdio',
        path: launcher,
        allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
      }),
    );
    const failedLaunch = await exec('/bin/sh', [launcher], {
      timeout: 1000,
      env: { HOME: f.home, PATH: '/usr/bin:/bin' },
    }).catch((error) => error);
    assert([126, 127].includes(failedLaunch.code), String(failedLaunch.code));
    const diagnosis = await f.doctor();
    assert.equal(diagnosis.code, 1, diagnosis.stdout);
    assert.match(
      diagnosis.stdout,
      /source target is not a readable regular file|recorded Node is not a regular executable file/,
    );
  });
}

test('doctor accepts generated launcher targets that are symlinks to usable regular files', async (t) => {
  if (process.platform !== 'darwin') return t.skip('Personal install diagnosis requires macOS');
  const f = await fixture(t);
  const script = join(f.home, 'source.js');
  const source = join(f.home, 'source-link.js');
  const node = join(f.home, 'node-link');
  await writeFile(script, 'console.log("synthetic diagnostic fixture");');
  await symlink(script, source);
  await symlink(process.execPath, node);
  const launcher = join(f.home, 'launcher');
  await writeFile(launcher, nativeLauncher(f.state, node, source), { mode: 0o700 });
  await writeFile(
    f.manifest,
    JSON.stringify({
      name: 'org.agentlane.browser',
      type: 'stdio',
      path: launcher,
      allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
    }),
  );
  assert.equal(
    (
      await exec('/bin/sh', [launcher], {
        env: { HOME: f.home, PATH: '/usr/bin:/bin' },
        timeout: 1000,
      })
    ).stdout.trim(),
    'synthetic diagnostic fixture',
  );
  assert.doesNotMatch((await f.doctor()).stdout, /FAIL/);
});
