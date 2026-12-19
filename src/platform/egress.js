import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { isAbsolute } from 'node:path';

const MAX_CONNECTIONS = 32;
const MAX_LIFETIME_MS = 120_000;
const DNS_TIMEOUT_MS = 5_000;

export function parseProxy(value) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('Invalid internal proxy');
  const url = new URL(value);
  const host = url.hostname;
  const address = host.startsWith('[') ? host.slice(1, -1) : host;
  const ip = net.isIP(address);
  const validHost =
    ip ||
    (host.length <= 253 &&
      host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
  if (
    value !== url.origin ||
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    !url.port ||
    Number(url.port) < 1 ||
    !validHost ||
    host.endsWith('.')
  )
    throw Error('Invalid internal proxy');
  return url.origin;
}
export function parseDocumentPaths(origin, paths) {
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 128 ||
    new Set(paths).size !== paths.length
  )
    throw Error('Invalid document paths');
  return paths.map((path) => {
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      path.length > 2048 ||
      /[%?#\\\u0000-\u0020]/.test(path)
    )
      throw Error('Invalid document path');
    const url = new URL(path, origin);
    if (url.origin !== origin || url.pathname !== path) throw Error('Invalid document path');
    return path;
  });
}

export function parseOrigins(origins) {
  if (!Array.isArray(origins) || !origins.length || origins.length > 128)
    throw Error('Provide 1–128 exact HTTPS origins');
  return [
    ...new Set(
      origins.map((value) => {
        if (typeof value !== 'string') throw Error('Invalid egress origin');
        const url = new URL(value);
        const host = url.hostname;
        if (
          value !== url.origin ||
          url.protocol !== 'https:' ||
          url.port ||
          url.username ||
          url.password ||
          net.isIP(host) ||
          host.length > 253 ||
          !host.includes('.') ||
          host.endsWith('.') ||
          !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
          /(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion|home|lan|arpa)$/.test(
            host,
          ) ||
          /(?:^|\.)example\.(?:com|net|org)$/.test(host)
        )
          throw Error('Egress origins must be exact canonical public HTTPS domains');
        return url.origin;
      }),
    ),
  ];
}

export function isPublicAddress(address) {
  try {
    const parsed = ipaddr.parse(address);
    if (
      parsed.kind() === 'ipv6' &&
      (!parsed.match(ipaddr.parseCIDR('2000::/3')) ||
        parsed.match(ipaddr.parseCIDR('2001::/23')) ||
        parsed.match(ipaddr.parseCIDR('3fff::/20')))
    )
      return false;
    // Reject mapped IPv6 as well as transition, private, reserved and multicast ranges.
    return (
      parsed.range() === 'unicast' && !(parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress())
    );
  } catch {
    return false;
  }
}

export async function startEgress({
  origins,
  host = '127.0.0.1',
  port = 0,
  internalNetwork = false,
  socketPath,
}) {
  const allowed = new Set(parseOrigins(origins).map((origin) => new URL(origin).hostname));
  if (host === '0.0.0.0' && internalNetwork !== true)
    throw Error('Non-loopback binding requires an explicitly isolated internal network');
  if (!['127.0.0.1', '::1', '0.0.0.0'].includes(host)) throw Error('Invalid proxy bind address');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid proxy port');
  if (
    socketPath !== undefined &&
    (typeof socketPath !== 'string' ||
      !isAbsolute(socketPath) ||
      socketPath.includes('\0') ||
      Buffer.byteLength(socketPath) > 100 ||
      port !== 0 ||
      host !== '127.0.0.1' ||
      internalNetwork)
  )
    throw Error('Invalid private proxy path');
  const sockets = new Set();
  const counters = { accepted: 0, denied: 0, active: 0, peak: 0 };
  let closing = false;
  const server = http.createServer(
    { maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000 },
    (_request, response) => {
      counters.denied++;
      response.writeHead(403, { Connection: 'close' });
      response.end();
    },
  );
  server.maxConnections = MAX_CONNECTIONS;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.setTimeout(5000, () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('connect', async (request, client, head) => {
    let upstream;
    let timer;
    let counted = false;
    const finish = () => {
      clearTimeout(timer);
      upstream?.destroy();
      client.destroy();
    };
    client.once('error', finish);
    client.once('close', () => {
      clearTimeout(timer);
      upstream?.destroy();
      if (counted) {
        counted = false;
        counters.active--;
      }
    });
    const deny = () => {
      counters.denied++;
      if (!client.destroyed) client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    };
    const match = /^([a-z0-9.-]+):443$/.exec(request.url || '');
    if (
      closing ||
      !match ||
      !allowed.has(match[1]) ||
      head.length ||
      counters.active >= MAX_CONNECTIONS
    ) {
      deny();
      return;
    }
    counted = true;
    counters.active++;
    counters.peak = Math.max(counters.peak, counters.active);
    timer = setTimeout(finish, MAX_LIFETIME_MS);
    let dnsTimer;
    try {
      const answers = await Promise.race([
        dns.lookup(match[1], { all: true, verbatim: true }),
        new Promise((_, reject) => {
          dnsTimer = setTimeout(() => reject(Error('DNS timeout')), DNS_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(dnsTimer);
      if (closing || client.destroyed) return;
      if (
        !answers.length ||
        answers.length > 32 ||
        answers.some(
          ({ address, family }) => !isPublicAddress(address) || net.isIP(address) !== family,
        )
      ) {
        deny();
        return;
      }
      // Use the validated numeric address. Never resolve the hostname a second time.
      upstream = net.connect({ host: answers[0].address, family: answers[0].family, port: 443 });
      upstream.once('error', finish);
      upstream.once('close', () => client.destroy());
      upstream.setTimeout(5000, finish);
      upstream.once('connect', () => {
        if (closing || client.destroyed) {
          finish();
          return;
        }
        counters.accepted++;
        client.setTimeout(30_000, finish);
        upstream.setTimeout(30_000, finish);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        client.pipe(upstream);
        upstream.pipe(client);
      });
    } catch {
      clearTimeout(dnsTimer);
      deny();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    if (socketPath) server.listen({ path: socketPath, backlog: MAX_CONNECTIONS }, resolve);
    else server.listen(port, host, resolve);
  });
  const bound = server.address();
  return {
    ...(socketPath
      ? { socketPath }
      : { url: `http://${host.includes(':') ? `[${host}]` : host}:${bound.port}` }),
    stats: () => ({ ...counters }),
    close: async () => {
      closing = true;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
