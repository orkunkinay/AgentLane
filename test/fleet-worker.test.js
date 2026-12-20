import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  validateConfig,
  openFleet,
  submitCollection,
  workOnce,
  pressureCapacity,
} from '../src/platform/worker.js';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fleet-worker-'));
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'fleet'),
    capacity: 2,
    paths: ['/'],
  });
  const f = openFleet(config, { init: true });
  t.after(() => {
    f.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { f, config };
}
const job = (id) => ({
  id,
  path: '/',
  fields: [{ name: 'title', role: 'heading', type: 'string' }],
});
test('collection executes with grants and validates typed result', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('one'));
  let closed = false;
  const launch = async () => ({
    open: async (_, ctx) => ctx.check(),
    read: async (ctx) => {
      ctx.check();
      assert.deepEqual(ctx.readRoles, ['heading']);
      assert(Object.isFrozen(ctx.readRoles));
      return { origin: config.origin, items: [{ role: 'heading', name: 'Public fixture' }] };
    },
    close: async () => {
      closed = true;
    },
  });
  assert.equal((await workOnce(f, config, { launch, capacity: 2 })).state, 'succeeded');
  assert.deepEqual(f.status('one', { includePrivate: true }).result, { title: 'Public fixture' });
  assert(closed);
});
test('revocation during await prevents subsequent observation', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('one'));
  let reads = 0;
  const launch = async () => ({
    open: async () => {
      f.control('revoke');
    },
    read: async () => {
      reads++;
    },
    close: async () => {},
  });
  await workOnce(f, config, { launch, capacity: 2 });
  assert.equal(reads, 0);
  assert.equal(f.status('one').state, 'unknown');
});
test('pressure, strict policy and malformed data fail closed', async (t) => {
  const { f, config } = fixture(t);
  assert.throws(() => validateConfig({ ...config, cookies: [] }));
  assert.throws(() => submitCollection(f, config, { ...job('one'), path: '/private' }));
  assert.throws(() =>
    submitCollection(f, config, {
      ...job('one'),
      fields: [{ name: 'secret', role: 'textbox', type: 'string' }],
    }),
  );
  assert.equal(pressureCapacity(config, { free: 1, total: 100, load: 0, cpus: 2 }), 0);
  submitCollection(f, config, job('two'));
  assert.equal((await workOnce(f, config, { capacity: 0 })).pressure, true);
  assert.equal(f.status('two').state, 'queued');
});
test('restart resumes queued jobs and rejects stale output after cancellation', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('one'));
  const second = openFleet(config);
  t.after(() => second.close());
  const launch = async () => ({
    open: async () => {},
    read: async () => {
      second.control('cancel', { id: 'one' });
      return { origin: config.origin, items: [{ role: 'heading', name: 'Stale' }] };
    },
    close: async () => {},
  });
  await workOnce(second, config, { launch, capacity: 2 });
  assert.equal(f.status('one').state, 'unknown');
  assert.equal(f.status('one', { includePrivate: true }).result, null);
});
test('dynamic field readiness retries observations without repeated guard writes', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('dynamic'));
  let reads = 0,
    writes = 0;
  const original = f.heartbeat.bind(f);
  f.heartbeat = (...args) => {
    writes++;
    return original(...args);
  };
  const launch = async () => ({
    open: async (_, ctx) => {
      for (let i = 0; i < 20; i++) ctx.check();
    },
    read: async (ctx) => {
      ctx.check();
      return {
        origin: config.origin,
        items: ++reads < 3 ? [] : [{ role: 'heading', name: 'Ready' }],
      };
    },
    close: async () => {},
  });
  assert.equal((await workOnce(f, config, { launch, capacity: 2 })).state, 'succeeded');
  assert.equal(reads, 3);
  assert.equal(writes, 0);
});
test('bounded JSON parsing rejects excessive structure and reserved keys', async () => {
  const { parseBoundedJSON } = await import('../src/platform/worker.js');
  assert.deepEqual(parseBoundedJSON('{"valid":[1,true]}'), { valid: [1, true] });
  assert.throws(() => parseBoundedJSON('['.repeat(34) + '0' + ']'.repeat(34)), /structure/);
  assert.throws(() => parseBoundedJSON('{"__proto__":{}}'), /Reserved/);
  assert.throws(() => parseBoundedJSON(' '.repeat(65537)), /size/);
});
test('pressure smoothly lowers admission before hard stop', () => {
  const c = { capacity: 16 };
  const GiB = 1024 ** 3;
  assert.equal(pressureCapacity(c, { free: 2 * GiB, total: 16 * GiB, load: 2, cpus: 8 }), 5);
  assert.equal(pressureCapacity(c, { free: 8 * GiB, total: 16 * GiB, load: 12, cpus: 8 }), 2);
  assert.equal(pressureCapacity(c, { free: 8 * GiB, total: 16 * GiB, load: 17, cpus: 8 }), 0);
});
test('incomplete samples cannot raise admission or override measured pressure', () => {
  const config = { capacity: 8 };
  const sample = { free: 6 * 1024 ** 3, total: 8 * 1024 ** 3, load: 0, cpus: 6 };
  assert.equal(pressureCapacity(config, sample), 6);
  const partial = { ...sample, conservative: true };
  assert.equal(pressureCapacity(config, partial), 1);
  assert.equal(pressureCapacity({ capacity: 0 }, partial), 0);
  for (const invalid of [
    { free: 10 * 1024 ** 3 },
    { free: 0 },
    { cpuPressure: 50 },
    { memoryPressure: 20 },
    { cpuPressure: -1 },
    { memoryPressure: -1 },
    { load: -1 },
    { load: 13 },
    { cpus: NaN },
  ])
    assert.equal(pressureCapacity(config, { ...partial, ...invalid }), 0);
});
test('execution and submission reject a mismatched fleet configuration before claiming', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('one'));
  let launches = 0;
  const wrong = { ...config, origin: 'https://www.mozilla.org' };
  assert.throws(() => submitCollection(f, wrong, job('two')), /configuration mismatch/);
  await assert.rejects(
    workOnce(f, wrong, {
      launch: async () => {
        launches++;
      },
    }),
    /configuration mismatch/,
  );
  assert.equal(launches, 0);
  assert.equal(f.status('one').state, 'queued');
  assert.equal(f.status('two'), null);
});

test('worker rejects paths that the browser would refuse before queue creation', () => {
  const base = {
    tenant: 'fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: '/tmp/fixture',
    capacity: 1,
    paths: ['/'],
  };
  for (const path of ['/%2f', '/x#hash', '/x?query', '/a/../b', '/']) {
    if (path === '/') assert.equal(validateConfig(base).paths[0], '/');
    else assert.throws(() => validateConfig({ ...base, paths: [path] }));
  }
});

test('article worker opt-in preserves grouped typed output and immutable scope', async (t) => {
  const { f, config } = fixture(t);
  const fields = [
    { name: 'title', role: 'heading', type: 'string' },
    { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
  ];
  const task = { id: 'articles', path: '/', fields, records: { container: 'article', limit: 2 } };
  submitCollection(f, config, task);
  submitCollection(f, config, task);
  let reads = 0;
  const launch = async () => ({
    open: async () => {},
    read: async (ctx) => {
      ctx.check();
      assert(Object.isFrozen(ctx.records));
      assert.deepEqual(ctx.records, { container: 'article', limit: 2 });
      reads++;
      return {
        origin: config.origin,
        truncated: false,
        groupSizes: [2, 2],
        items: [
          ['heading', 'One'],
          ['text', 'Venue Hall A'],
          ['heading', 'Two'],
          ['text', 'Venue Hall B'],
        ].map(([role, name], i) => ({ role, name, ref: (i + 1).toString(16).padStart(32, '0') })),
      };
    },
    close: async () => {},
  });
  assert.equal((await workOnce(f, config, { launch, capacity: 2 })).state, 'succeeded');
  assert.equal(reads, 1);
  assert.deepEqual(f.status('articles', { includePrivate: true }).result, {
    extent: 'viewport',
    records: [
      { title: 'One', venue: 'Hall A' },
      { title: 'Two', venue: 'Hall B' },
    ],
  });
  assert.equal((await workOnce(f, config, { launch, capacity: 2 })).worked, false);
});
test('legacy job payload omits record mode and article cancellation cannot publish output', async (t) => {
  const { f, config } = fixture(t);
  submitCollection(f, config, job('legacy'));
  const payload = f.status('legacy', { includePrivate: true }).payload;
  assert(!Object.hasOwn(payload, 'records'));
  f.control('cancel', { id: 'legacy' });
  submitCollection(f, config, {
    id: 'article-cancel',
    path: '/',
    records: { container: 'article', limit: 1 },
    fields: [
      { name: 'title', role: 'heading', type: 'string' },
      { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
    ],
  });
  const launch = async () => ({
    open: async () => {},
    read: async () => {
      f.control('cancel', { id: 'article-cancel' });
      return {
        origin: config.origin,
        truncated: false,
        groupSizes: [2],
        items: [
          { role: 'heading', name: 'One', ref: '1'.repeat(32) },
          { role: 'text', name: 'Venue Hall A', ref: '2'.repeat(32) },
        ],
      };
    },
    close: async () => {},
  });
  await workOnce(f, config, { launch, capacity: 2 });
  assert.notEqual(f.status('article-cancel').state, 'succeeded');
  assert.equal(f.status('article-cancel', { includePrivate: true }).result, null);
});
