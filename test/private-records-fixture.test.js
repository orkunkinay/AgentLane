import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  articleJob,
  articleHTML,
  checkFixtureLogs,
} from '../deploy/worker/private-network-test.mjs';
import { validateCollection, validateConfig } from '../src/platform/worker.js';
import { recordResult } from '../src/platform/fields.js';
const config = validateConfig({
  tenant: 'synthetic',
  origin: 'https://positive.agentlane-fixture.org',
  proxy: 'http://egress:8080',
  directory: '/state/fleet',
  capacity: 1,
  paths: ['/events', '/events-incomplete'],
});
test('privacy evidence requires real service events in captured logs and excludes markers on either stream', () => {
  const stdout = '{"event":"egress_ready"}\n',
    stderr = '{"event":"worker.settled","slot":1}\n';
  const pair = { status: 0, stdout, stderr };
  for (const role of ['worker', 'egress']) {
    const receipt = checkFixtureLogs(role, pair);
    assert.equal(receipt.stdoutBytes, Buffer.byteLength(stdout));
    assert.equal(receipt.stderrBytes, Buffer.byteLength(stderr));
    assert(!JSON.stringify(receipt).includes('slot'));
    for (const change of [
      { status: 1 },
      { error: Error('private') },
      { signal: 'SIGTERM' },
      { stdout: '', stderr: '' },
      { stdout: stdout + 'page_canary_example' },
      { stderr: stderr + 'page_canary_example' },
      { stdout: stdout + 'North Hall' },
      { stderr: stderr + 'Jazz' },
    ]) {
      assert.throws(
        () => checkFixtureLogs(role, { ...pair, ...change }),
        (error) => !/page_canary|Jazz|North Hall|private/.test(error.message),
      );
    }
  }
  assert.throws(
    () => checkFixtureLogs('worker', { status: 0, stderr: '', stdout }),
    /Missing expected/,
  );
  assert.throws(
    () => checkFixtureLogs('egress', { status: 0, stdout: '', stderr }),
    /Missing expected/,
  );
});
test('article fixture CLI emits a valid isolated collection recipe without invoking Docker', () => {
  const raw = execFileSync(
    process.execPath,
    ['deploy/worker/private-network-test.mjs', 'record-job', 'valid', '/events'],
    { encoding: 'utf8', timeout: 3000 },
  );
  const job = validateCollection(JSON.parse(raw), config);
  assert.deepEqual(job.records, { container: 'article', limit: 2 });
  assert(Object.isFrozen(job.records));
  assert.equal(job.fields.length, 4);
  assert.equal(job.path, '/events');
  const bad = spawnSync(
    process.execPath,
    ['deploy/worker/private-network-test.mjs', 'record-job', 'valid', '/outside'],
    { encoding: 'utf8', timeout: 3000 },
  );
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Invalid article fixture job/);
});
test('shared article recipe separates repeated titles and refuses incomplete records', () => {
  const job = articleJob('records-valid', '/events');
  const raw = {
    origin: config.origin,
    truncated: false,
    groupSizes: [4, 4],
    items: [
      ['heading', 'Jazz'],
      ['text', 'Venue North Hall'],
      ['text', 'Price 12'],
      ['text', 'Date 2026-12-20'],
      ['heading', 'Jazz'],
      ['text', 'Date 2026-12-21'],
      ['text', 'Price 19'],
      ['text', 'Venue South Hall'],
    ].map(([role, name], i) => ({ role, name, ref: (i + 1).toString(16).padStart(32, '0') })),
  };
  assert.deepEqual(
    recordResult(raw, job.fields, config.origin, job.records).records.map((r) => ({ ...r })),
    [
      { title: 'Jazz', venue: 'North Hall', price: 12, date: '2026-12-20' },
      { title: 'Jazz', venue: 'South Hall', price: 19, date: '2026-12-21' },
    ],
  );
  raw.items.pop();
  raw.groupSizes = [4, 3];
  assert.throws(() => recordResult(raw, job.fields, config.origin, job.records), {
    code: 'FIELD_NOT_READY',
  });
  assert.equal(articleHTML('/outside'), undefined);
});
