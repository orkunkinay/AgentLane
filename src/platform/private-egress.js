// The Compose worker has only loopback. It can reach its one CONNECT policy
// through a read-only mount containing a same-UID socket, never a network bridge.
import { chmodSync, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { lookup } from 'node:dns/promises';
import { DatabaseSync } from 'node:sqlite';
import { startEgress } from './egress.js';
import { configHash } from './worker.js';
import { ensurePrivateSQLiteFiles } from './sqlite-files.js';

export const privateDirectory = '/run/agentlane';
const fail = () => {
  throw Error('Private egress unavailable');
};
function own(info) {
  if (info.uid !== process.getuid() || info.mode & 0o077) fail();
}
export function endpoint(config, directory = privateDirectory) {
  const folder = lstatSync(directory);
  own(folder);
  if (
    !folder.isDirectory() ||
    realpathSync(directory) !== directory ||
    !['http://127.0.0.1:8080', 'http://egress:8080'].includes(config.proxy)
  )
    fail();
  const path = join(directory, configHash(config).slice(0, 32) + '.sock');
  if (Buffer.byteLength(path) > 100) fail();
  return path;
}
function socketInfo(path) {
  const info = lstatSync(path);
  own(info);
  if (!info.isSocket() || info.nlink !== 1) fail();
  return info;
}
async function ping(options) {
  await new Promise((resolve, reject) => {
    const peer = net.connect(options);
    peer.once('error', reject);
    peer.setTimeout(1500, () => peer.destroy(Error('Egress unavailable')));
    peer.once('connect', () => {
      peer.destroy();
      resolve();
    });
  });
}
export async function checkGateway(config, directory) {
  const path = endpoint(config, directory);
  socketInfo(path);
  await ping({ path });
}

// A process-scoped exclusive lock also protects the short stale-socket
// recovery window. The lock database is private and has no application data.
function lockDirectory(directory) {
  const path = join(directory, 'listener.lock');
  if (!ensurePrivateSQLiteFiles(path)) fail();
  // Closing any independently opened descriptor here may drop another
  // SQLite connection's POSIX locks in this process. Use metadata only.
  function identity() {
    const info = lstatSync(path);
    own(info);
    if (!info.isFile() || info.nlink !== 1) fail();
    return info;
  }
  const before = identity();
  const db = new DatabaseSync(path);
  try {
    const after = identity();
    if (after.dev !== before.dev || after.ino !== before.ino) fail();
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function serveGateway(config, directory = privateDirectory) {
  const path = endpoint(config, directory);
  const lock = lockDirectory(directory);
  let proxy;
  try {
    if (lstatSync(path, { throwIfNoEntry: false })) {
      const prior = socketInfo(path);
      try {
        await ping({ path });
        fail();
      } catch (error) {
        if (error.code !== 'ECONNREFUSED') throw error;
      }
      const current = socketInfo(path);
      if (prior.dev !== current.dev || prior.ino !== current.ino) fail();
      unlinkSync(path);
    }
    proxy = await startEgress({ origins: [config.origin], socketPath: path });
    chmodSync(path, 0o600);
    socketInfo(path);
    let closing;
    return {
      stats: proxy.stats,
      close: () => (closing ??= proxy.close().finally(() => lock.close())),
    };
  } catch (error) {
    try {
      await proxy?.close();
    } finally {
      lock.close();
    }
    throw error;
  }
}

// The HTTP proxy endpoint is a byte relay inside the worker's own network
// namespace. It cannot select a remote destination or resolve an origin.
export async function forwardLoopback(path, port = 0) {
  socketInfo(path);
  const peers = new Set();
  const server = net.createServer((browser) => {
    const gateway = net.connect({ path });
    const close = () => {
      browser.destroy();
      gateway.destroy();
    };
    for (const stream of [browser, gateway]) {
      peers.add(stream);
      stream.setTimeout(30000, close);
      stream.once('error', close);
      stream.once('close', () => {
        peers.delete(stream);
        close();
      });
    }
    gateway.once('connect', () => {
      browser.pipe(gateway);
      gateway.pipe(browser);
    });
  });
  server.maxConnections = 32;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, backlog: 32 }, resolve);
  });
  let closing;
  return {
    port: server.address().port,
    close: () =>
      (closing ??= new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        for (const stream of peers) stream.destroy();
      })),
  };
}
export async function privateWorker(config) {
  if (process.platform !== 'linux') fail();
  const interfaces = Object.values(networkInterfaces()).flat();
  if (!interfaces.some((i) => i.address === '127.0.0.1') || interfaces.some((i) => !i.internal))
    fail();
  await checkGateway(config);
  // Preserve previously granted proxy names only with a container-local hosts
  // entry. Never route the browser to an address outside its namespace.
  if (config.proxy === 'http://egress:8080') {
    const addresses = await lookup('egress', { all: true });
    if (!addresses.length || addresses.some((ip) => ip.address !== '127.0.0.1')) fail();
  }
  return forwardLoopback(endpoint(config), 8080);
}
