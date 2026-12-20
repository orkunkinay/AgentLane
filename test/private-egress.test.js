import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  checkGateway,
  endpoint,
  forwardLoopback,
  serveGateway,
} from '../src/platform/private-egress.js';
import { startEgress } from '../src/platform/egress.js';

function fixture(t) {
  const directory = realpathSync(mkdtempSync('/tmp/al-proxy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = {
    tenant: 'fixture',
    origin: 'https://gateway.agentlane-fixture.org',
    directory: '/state/fleet',
    paths: ['/'],
    capacity: 1,
    proxy: 'http://127.0.0.1:8080',
  };
  return { directory, config, path: endpoint(config, directory) };
}
async function denied(port) {
  const peer = net.connect({ host: '127.0.0.1', port });
  peer.setTimeout(3000, () => peer.destroy(Error('timeout')));
  let body = '';
  peer.on('data', (data) => (body += data));
  peer.write('CONNECT denied.example.org:443 HTTP/1.1\r\nHost: denied.example.org:443\r\n\r\n');
  await once(peer, 'close');
  assert.match(body, /^HTTP\/1\.1 403 Forbidden/);
}

test('socket listener exposes no TCP address and binds the whole tenant configuration', async (t) => {
  const { directory, config, path } = fixture(t);
  const server = await serveGateway(config, directory);
  const forwarder = await forwardLoopback(path);
  try {
    assert.equal(server.url, undefined);
    assert.equal(lstatSync(path).mode & 0o777, 0o600);
    const inode = lstatSync(path).ino;
    await checkGateway(config, directory);
    await assert.rejects(serveGateway(config, directory));
    await assert.rejects(serveGateway({ ...config, tenant: 'other' }, directory));
    for (const edit of [
      { tenant: 'other' },
      { origin: 'https://other.agentlane-fixture.org' },
      { paths: ['/private'] },
      { proxy: 'http://other:8080' },
    ])
      await assert.rejects(checkGateway({ ...config, ...edit }, directory));
    assert.equal(lstatSync(path).ino, inode);
    await denied(forwarder.port);
    assert.equal(server.stats().denied, 1);
  } finally {
    await forwarder.close();
    await server.close();
  }
  await assert.rejects(checkGateway(config, directory));
  await assert.rejects(
    startEgress({
      origins: [config.origin],
      socketPath: path,
      host: '0.0.0.0',
      internalNetwork: true,
    }),
  );
  await assert.rejects(
    startEgress({ origins: [config.origin], socketPath: path + '-'.repeat(128) }),
  );
});

test('private egress refuses linked or broad directories and never removes a live or unrelated path', async (t) => {
  const { directory, config, path } = fixture(t);
  chmodSync(directory, 0o755);
  await assert.rejects(serveGateway(config, directory));
  chmodSync(directory, 0o700);
  const marker = join(directory, 'marker');
  writeFileSync(marker, 'fixture', { mode: 0o600 });
  for (const name of [path, join(directory, 'listener.lock')]) {
    rmSync(name, { force: true });
    symlinkSync(marker, name);
    await assert.rejects(serveGateway(config, directory));
    assert(lstatSync(name).isSymbolicLink());
    assert.equal(readFileSync(marker, 'utf8'), 'fixture');
    rmSync(name);
  }
  const other = net.createServer((client) => client.destroy());
  other.listen(path);
  await once(other, 'listening');
  chmodSync(path, 0o600);
  try {
    const inode = lstatSync(path).ino;
    await assert.rejects(serveGateway(config, directory));
    assert.equal(lstatSync(path).ino, inode);
  } finally {
    other.close();
  }
});

test('a duplicate local gateway start preserves the exclusive lock observed by another process', async (t) => {
  const { directory, config } = fixture(t);
  function state() {
    const check = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.argv[1]);
      try {
        db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; ROLLBACK');
        console.log('available');
      } catch (error) {
        if (![5,6].includes(error.errcode&255)) throw error;
        console.log('held');
      } finally { db.close(); }`,
        join(directory, 'listener.lock'),
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.ifError(check.error);
    assert.equal(check.status, 0);
    return check.stdout.trim();
  }
  const server = await serveGateway(config, directory);
  try {
    assert.equal(state(), 'held');
    await assert.rejects(serveGateway(config, directory));
    assert.equal(state(), 'held');
    await checkGateway(config, directory);
  } finally {
    await server.close();
  }
  assert.equal(state(), 'available');
});

test('gateway kill releases its process lock and only the proven stale socket is recovered', async (t) => {
  const { directory, config, path } = fixture(t);
  const moduleUrl = new URL('../src/platform/private-egress.js', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { serveGateway } from ${JSON.stringify(moduleUrl)};
    await serveGateway(${JSON.stringify(config)},${JSON.stringify(directory)});
    console.log('started');
  `,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const exit = once(child, 'exit');
  try {
    const [status] = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      exit.then(() => {
        throw Error('gateway failed to start');
      }),
    ]);
    assert.equal(status.toString().trim(), 'started');
    await checkGateway(config, directory);
    await assert.rejects(serveGateway(config, directory));
    await checkGateway(config, directory);
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  assert(lstatSync(path).isSocket());
  const replacement = await serveGateway(config, directory);
  try {
    await checkGateway(config, directory);
  } finally {
    await replacement.close();
  }
});
