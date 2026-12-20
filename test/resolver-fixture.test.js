import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dnsAnswer,
  site,
  address,
  assertPrivateNamespace,
} from '../deploy/worker/resolver-fixture.mjs';
import { isPublicAddress, parseOrigins } from '../src/platform/egress.js';
function question(name = site, type = 1) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(217, 0);
  head.writeUInt16BE(0x0100, 2);
  head.writeUInt16BE(1, 4);
  return Buffer.concat([
    head,
    ...name
      .split('.')
      .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0, 0, type, 0, 1]),
  ]);
}
test('synthetic DNS emits authoritative TTL-zero public, mixed and private answers', () => {
  for (const [mode, expected] of [
    ['public', [address]],
    ['mixed', [address, '127.0.0.1']],
    ['private', ['127.0.0.1']],
  ]) {
    const answer = dnsAnswer(question(), mode);
    assert.equal(answer.name, site);
    assert.deepEqual(answer.addresses, expected);
    assert.equal(answer.response.readUInt16BE(0), 217);
    assert.equal(answer.response.readUInt16BE(2), 0x8500);
    assert.equal(answer.response.readUInt16BE(6), expected.length);
    const start = question().length;
    for (let n = 0; n < expected.length; n++) {
      assert.equal(answer.response.readUInt32BE(start + n * 16 + 6), 0);
      assert.equal(
        answer.response.subarray(start + n * 16 + 12, start + n * 16 + 16).join('.'),
        expected[n],
      );
    }
  }
  assert(isPublicAddress(address));
  assert(!isPublicAddress('127.0.0.1'));
  assert.deepEqual(parseOrigins(['https://' + site]), ['https://' + site]);
});
test('flip mode supplies a public first lookup and private subsequent lookups', () => {
  assert.deepEqual(dnsAnswer(question(), 'flip', 0).addresses, [address]);
  assert.deepEqual(dnsAnswer(question(), 'flip', 1).addresses, ['127.0.0.1']);
  assert.deepEqual(dnsAnswer(question(), 'flip', 2).addresses, ['127.0.0.1']);
  assert.deepEqual(dnsAnswer(question(site, 28), 'flip').addresses, []);
});
test('unrelated names never recurse, and malformed fixture questions fail closed', () => {
  const absent = dnsAnswer(question('unlisted.agentlane-fixture.org'), 'public');
  assert.equal(absent.response.readUInt16BE(2), 0x8503);
  assert.deepEqual(absent.addresses, []);
  for (const packet of [
    Buffer.alloc(0),
    Buffer.alloc(513),
    Buffer.concat([question(), Buffer.from([0])]),
  ])
    assert.throws(() => dnsAnswer(packet, 'public'));
  const compressed = question();
  compressed[12] = 0xc0;
  assert.throws(() => dnsAnswer(compressed, 'public'));
  const two = question();
  two.writeUInt16BE(2, 4);
  assert.throws(() => dnsAnswer(two, 'public'));
  assert.throws(() => dnsAnswer(question(), 'unlisted-mode'));
});
test('container-only mode refuses ordinary host execution', () => {
  if (!process.env.AGENTLANE_RESOLVER_FIXTURE)
    assert.throws(() => assertPrivateNamespace(), /network-none/);
});
