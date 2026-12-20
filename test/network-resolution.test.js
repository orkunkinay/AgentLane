import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import net from 'node:net';
import { startEgress } from '../src/platform/egress.js';

test('new tunnels revalidate changed DNS while an admitted tunnel uses its pinned numeric address', async (t) => {
  let hits = 0,
    lookups = 0,
    phase = 'public',
    dialed;
  const fixture = net.createServer((peer) => {
    hits++;
    peer.end('synthetic-fixture');
  });
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const connect = net.connect.bind(net);
  t.mock.method(dns, 'lookup', async () => {
    lookups++;
    if (phase === 'public') return [{ address: '8.8.8.8', family: 4 }];
    if (phase === 'private') return [{ address: '127.0.0.1', family: 4 }];
    if (phase === 'mixed')
      return [
        { address: '8.8.8.8', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ];
    throw Error('controlled resolver unavailable');
  });
  t.mock.method(net, 'connect', (options) => {
    if (options.port === 443) {
      dialed = options;
      phase = 'private';
      return connect({ host: '127.0.0.1', port: fixture.address().port });
    }
    return connect(options);
  });
  const proxy = await startEgress({ origins: ['https://positive.agentlane-fixture.org'] });
  const exchange = () =>
    new Promise((resolve, reject) => {
      const peer = connect({ host: '127.0.0.1', port: Number(new URL(proxy.url).port) });
      let reply = '';
      peer.setTimeout(2000, () => peer.destroy(Error('fixture timeout')));
      peer.on('error', reject);
      peer.on('data', (chunk) => (reply += chunk));
      peer.on('end', () => resolve(reply));
      peer.on('connect', () =>
        peer.write(
          'CONNECT positive.agentlane-fixture.org:443 HTTP/1.1\r\nHost: positive.agentlane-fixture.org:443\r\n\r\n',
        ),
      );
    });
  try {
    assert.match(await exchange(), /200 Connection Established/);
    assert.deepEqual(dialed, { host: '8.8.8.8', family: 4, port: 443 });
    assert.equal(lookups, 1);
    assert.equal(hits, 1);
    assert.match(await exchange(), /403 Forbidden/);
    phase = 'mixed';
    assert.match(await exchange(), /403 Forbidden/);
    phase = 'unavailable';
    assert.match(await exchange(), /403 Forbidden/);
    assert.equal(lookups, 4);
    assert.equal(hits, 1);
    assert.equal(proxy.stats().accepted, 1);
    assert.equal(proxy.stats().denied, 3);
  } finally {
    await proxy.close();
    await new Promise((resolve) => fixture.close(resolve));
  }
});
