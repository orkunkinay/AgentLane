import test from 'node:test';
import assert from 'node:assert/strict';
import { containerId, removeOwned } from '../src/container-ownership.js';

const id = 'a'.repeat(64);
const spec = { name: 'fixture', owner: 'lease-a', image: 'sha256:abc' };

test('uncertain creation cleans only the immutable ID of the witnessed owner and image', async () => {
  const calls = [];
  await removeOwned(
    async (args) => {
      calls.push(args);
      return { stdout: id + ' sha256:abc lease-a\n' };
    },
    { ...spec, onVerified: (verified) => calls.push(['witness', verified]) },
  );
  assert.equal(calls[0].at(-1), spec.name);
  assert.deepEqual(calls[1], ['witness', id]);
  assert.deepEqual(calls[2], ['rm', '--force', '--volumes', id]);
});

test('a replacement container survives cleanup even if it uses the same name', async () => {
  for (const details of ['sha256:abc lease-b', 'sha256:def lease-a']) {
    const calls = [];
    await assert.rejects(
      removeOwned(async (args) => {
        calls.push(args);
        return { stdout: id + ' ' + details };
      }, spec),
      /preserved/,
    );
    assert.equal(calls.length, 1);
  }
  assert.throws(() => containerId('fixture'), /exact container ID/);
});
