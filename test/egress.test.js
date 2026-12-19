import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dns from 'node:dns/promises';
import { parseOrigins, isPublicAddress, startEgress } from '../src/platform/egress.js';

test('origin grants accept only canonical explicit public HTTPS domains', () => {
  assert.deepEqual(parseOrigins(['https://www.wikipedia.org']), ['https://www.wikipedia.org']);
  for (const origin of [
    'http://www.wikipedia.org',
    'https://www.wikipedia.org/',
    'https://WWW.wikipedia.org',
    'https://a:b@www.wikipedia.org',
    'https://127.0.0.1',
    'https://[::1]',
    'https://a.local',
    'https://a.internal',
    'https://a.test',
    'https://a.example.com',
    'https://a.onion',
    'https://a.org:443',
    'https://a.org:444',
    'https://*.a.org',
    'https://a.org/path',
    'https://a.org?x=1',
    'https://a.org.',
  ]) {
    assert.throws(() => parseOrigins([origin]), origin);
  }
  assert.throws(() => parseOrigins([]));
});

test('special, mapped and transition addresses fail closed', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.1.1',
    '172.16.1.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:8.8.8.8',
    '2002:0808:0808::1',
    '64:ff9b::808:808',
    'not-an-ip',
  ])
    assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
});

function exchange(url, request) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const socket = net.connect({ host: target.hostname, port: Number(target.port) });
    let data = '';
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

test('proxy denies plain HTTP, unknown hosts and mixed public/private DNS without dialing', async (t) => {
  let lookups = 0;
  t.mock.method(dns, 'lookup', async () => {
    lookups++;
    return [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
  });
  const proxy = await startEgress({ origins: ['https://www.wikipedia.org'] });
  try {
    assert.match(
      await exchange(
        proxy.url,
        'GET http://www.wikipedia.org/ HTTP/1.1\r\nHost: www.wikipedia.org\r\n\r\n',
      ),
      /403/,
    );
    assert.match(
      await exchange(proxy.url, 'CONNECT other.org:443 HTTP/1.1\r\nHost: other.org\r\n\r\n'),
      /403/,
    );
    assert.equal(lookups, 0);
    assert.match(
      await exchange(
        proxy.url,
        'CONNECT www.wikipedia.org:443 HTTP/1.1\r\nHost: www.wikipedia.org\r\n\r\n',
      ),
      /403/,
    );
    assert.equal(lookups, 1);
    assert.equal(proxy.stats().accepted, 0);
  } finally {
    await proxy.close();
  }
});

test('non-loopback binding needs explicit internal network configuration', async () => {
  await assert.rejects(startEgress({ origins: ['https://www.wikipedia.org'], host: '0.0.0.0' }));
});

test('successful tunnel pins validated numeric address and releases resources', async (t) => {
  const fixture = net.createServer((socket) => socket.on('data', () => socket.end('fixture-ok')));
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const connect = net.connect.bind(net);
  let pinned;
  t.mock.method(net, 'connect', (options) => {
    if (options.port === 443) {
      pinned = options;
      return connect({ host: '127.0.0.1', port: fixture.address().port });
    }
    return connect(options);
  });
  const proxy = await startEgress({ origins: ['https://www.wikipedia.org'] });
  try {
    const result = await new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port: Number(new URL(proxy.url).port) });
      let output = '';
      socket.on('connect', () =>
        socket.write('CONNECT www.wikipedia.org:443 HTTP/1.1\r\nHost: www.wikipedia.org\r\n\r\n'),
      );
      socket.on('data', (chunk) => {
        output += chunk;
        if (output.endsWith('\r\n\r\n')) socket.write('fixture-request');
      });
      socket.on('end', () => resolve(output));
      socket.on('error', reject);
    });
    assert.match(result, /200 Connection Established/);
    assert.match(result, /fixture-ok/);
    assert.deepEqual(pinned, { host: '8.8.8.8', family: 4, port: 443 });
    assert.equal(proxy.stats().accepted, 1);
  } finally {
    await proxy.close();
    await new Promise((resolve) => fixture.close(resolve));
  }
});

test('proxy and document configuration reject parser normalization and inconsistent paths', async () => {
  const { parseProxy, parseDocumentPaths } = await import('../src/platform/egress.js');
  assert.equal(parseProxy('http://egress:8080'), 'http://egress:8080');
  assert.equal(parseProxy('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  for (const value of [
    'http://egress',
    'http://egress:8080/',
    'http://egress:8080/#',
    'http://EGRESS:8080',
    'http://a@egress:8080',
    'http://egress.:8080',
    'http://egress:80',
    'http://egress:0',
    'http://egress:8080\\n',
  ])
    assert.throws(() => parseProxy(value), value);
  for (const path of ['/%61', '/x?y', '/x#z', '/a/../b', '/x\\\\y', '/ x', '//foreign.org'])
    assert.throws(() => parseDocumentPaths('https://allowed.org', [path]), path);
  assert.throws(() => parseDocumentPaths('https://allowed.org', ['/', '/']));
});
