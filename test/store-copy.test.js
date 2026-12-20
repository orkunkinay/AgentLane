// The current source candidate and the historical store receipt are different
// artifacts. This guards copy drift without claiming a live review decision.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const json = async (path) => JSON.parse(await read(path));

test('candidate listing explains every extension permission and HTTP(S) host pattern', async () => {
  const manifest = await json('extension/manifest.json');
  const listing = await json('docs/store/listing.json');
  const receipt = await json('docs/store/submission-status.json');
  assert.equal(listing.name, manifest.name);
  assert.equal(listing.summary, manifest.description);
  assert.equal(listing.extensionId, receipt.extensionId);
  assert(listing.summary.length > 0 && listing.summary.length <= 132);
  assert(listing.sourceStatus.includes(manifest.version));
  assert(listing.sourceStatus.includes(receipt.version));
  for (const [declared, explained] of [
    [manifest.permissions, listing.permissions],
    [manifest.host_permissions, listing.hostPermissions],
  ]) {
    assert.deepEqual([...declared].sort(), Object.keys(explained).sort());
    for (const name of declared) {
      const copy = explained[name].trim();
      // A local readability target, independent of any dashboard input limits.
      assert(copy.length >= 50 && copy.length <= 900, name);
    }
  }
  assert.equal(listing.remoteCode, false);
  assert.equal(listing.dataHandling.saleAdvertisingCredit, false);
  const detailed = await read('docs/store/description.txt');
  assert(detailed.length > 0 && detailed.length <= 16000);
  assert(detailed.includes(listing.privacyPolicy));
  for (const text of [listing.summary, detailed, await read('docs/store/reviewer-short.txt')]) {
    assert.match(text, /MCP/);
    assert.match(text, /SDK/);
    assert.match(text, /local (bridge|host)|native (messaging )?host/i);
  }
});

test('profile stop, consent and retention guidance reaches the operator', async () => {
  const setup = await read('extension/setup.html');
  const privacy = await read('privacy/index.html');
  const review = await read('docs/store/reviewer-instructions.md');
  const description = await read('docs/store/description.txt');
  for (const text of [setup, privacy, review, description]) {
    assert.match(text, /Stop browser access/);
    assert.match(text, /Optional SDK access/);
    assert.match(text, /fingerprint/i);
    assert.match(text, /receipt/i);
  }
  for (const text of [privacy, description]) {
    assert.match(text, /stop marker/i);
    assert.match(text, /new consent/i);
    assert.match(text, /held (?:tab|for release)/i);
  }
  assert.match(setup, /Chrome saves the stop/);
  for (const id of ['semantic-consent', 'consent']) {
    const input = setup.match(new RegExp('<input[^>]+id="' + id + '"[^>]*>'))?.[0];
    assert(input);
    assert.doesNotMatch(input, /\bchecked\b/);
  }
});
