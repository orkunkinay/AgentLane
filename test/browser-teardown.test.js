import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserCloser, launchFixture } from '../src/platform/isolated.js';
import { openFleet, validateConfig, submitCollection, workOnce } from '../src/platform/worker.js';
import { createPoolRunner } from '../src/platform/pool.js';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
const turn = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t, leaseMs = 30000) {
  const root = mkdtempSync(join(tmpdir(), 'browser-teardown-'));
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://positive.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'fleet'),
    capacity: 1,
    leaseMs,
    paths: ['/'],
  });
  const fleet = openFleet(config, { init: true });
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  const submit = (id) =>
    submitCollection(fleet, config, {
      id,
      path: '/',
      fields: [{ name: 'title', role: 'heading', type: 'string' }],
    });
  return { fleet, config, submit };
}
test('abort and explicit close immediately fence authority and join one teardown promise', async () => {
  const done = deferred(),
    abort = new AbortController();
  let calls = 0,
    fences = 0;
  const close = browserCloser(
    {
      close() {
        calls++;
        return done.promise;
      },
    },
    () => fences++,
    abort.signal,
  );
  abort.abort();
  const first = close(),
    second = close();
  assert.equal(first, second);
  assert.equal(fences, 1);
  let settled = false;
  first.then(() => (settled = true));
  await turn();
  assert.equal(calls, 1);
  assert.equal(settled, false);
  done.resolve();
  await Promise.all([first, second]);
  assert.equal(settled, true);
  assert.equal(close(), first);
});
test('failed close remains fenced and every joining caller receives an opaque fatal failure', async () => {
  let calls = 0,
    fences = 0;
  const close = browserCloser(
    {
      close() {
        calls++;
        throw Error('private synthetic content');
      },
    },
    () => fences++,
  );
  const first = close();
  await assert.rejects(
    first,
    (e) => e.code === 'BROWSER_CLEANUP_FAILED' && !e.message.includes('private synthetic'),
  );
  assert.equal(close(), first);
  await assert.rejects(close(), { code: 'BROWSER_CLEANUP_FAILED' });
  assert.equal(calls, 1);
  assert.equal(fences, 1);
});
test('unresponsive teardown has a bounded failure and does not regain authority after late completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const done = deferred();
  let calls = 0;
  const close = browserCloser(
    {
      close() {
        calls++;
        return done.promise;
      },
    },
    () => {},
  );
  const pending = close();
  const rejected = assert.rejects(pending, { code: 'BROWSER_CLEANUP_FAILED' });
  await Promise.resolve();
  t.mock.timers.tick(10000);
  await rejected;
  done.resolve();
  await Promise.resolve();
  assert.equal(close(), pending);
  assert.equal(calls, 1);
});
test('setup failure waits for teardown and failed setup cleanup surfaces as fatal', async (t) => {
  const original = process.env.TMPDIR;
  const scratch = mkdtempSync(join(tmpdir(), 'teardown-failed-'));
  process.env.TMPDIR = scratch;
  t.after(() => {
    if (original === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = original;
    rmSync(scratch, { recursive: true, force: true });
  });
  const done = deferred(),
    started = deferred();
  let calls = 0;
  t.mock.method(chromium, 'launch', async () => ({
    newContext() {
      started.resolve();
      throw Error('setup refused');
    },
    close() {
      calls++;
      return done.promise;
    },
  }));
  let settled = false;
  const pending = launchFixture({ origin: 'http://127.0.0.1:9999' });
  pending.catch(() => (settled = true));
  await started.promise;
  await turn();
  assert.equal(settled, false);
  assert.equal(calls, 1);
  done.reject(Error('private setup details'));
  await assert.rejects(pending, { code: 'BROWSER_CLEANUP_FAILED' });
});
test('abort during launch joins cleanup before the factory returns without preparing a context', async (t) => {
  const launched = deferred(),
    done = deferred(),
    abort = new AbortController();
  let calls = 0,
    contexts = 0;
  t.mock.method(chromium, 'launch', () => launched.promise);
  const pending = launchFixture({ origin: 'http://127.0.0.1:9999', signal: abort.signal });
  let settled = false;
  pending.catch(() => (settled = true));
  abort.abort();
  launched.resolve({
    newContext() {
      contexts++;
    },
    close() {
      calls++;
      return done.promise;
    },
  });
  await turn();
  assert.equal(settled, false);
  assert.equal(contexts, 0);
  assert.equal(calls, 1);
  done.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
});
test('workOnce joins the abort-started close before releasing its local execution slot', async (t) => {
  const { fleet, config, submit } = fixture(t);
  submit('one');
  submit('two');
  const done = deferred(),
    closing = deferred();
  let closes = 0;
  const launch = async ({ signal }) => ({
    open: async () => {},
    read: async () => ({
      origin: config.origin,
      items: [{ role: 'heading', name: 'Synthetic title' }],
    }),
    close: browserCloser(
      {
        close() {
          closes++;
          closing.resolve();
          return done.promise;
        },
      },
      () => {},
      signal,
    ),
  });
  let settled = false;
  const pending = workOnce(fleet, config, { launch, capacity: 1 }).then((r) => {
    settled = true;
    return r;
  });
  await closing.promise;
  await turn();
  assert.equal(settled, false);
  assert.equal(closes, 1);
  assert.equal(fleet.status('two').state, 'queued');
  done.resolve();
  assert.equal((await pending).state, 'succeeded');
  assert.equal(closes, 1);
});
for (const cancel of [false, true])
  test(
    'pool quarantines failed cleanup and does not claim another job' +
      (cancel ? ' during shutdown' : ''),
    async (t) => {
      const { fleet, config, submit } = fixture(t);
      submit('one');
      submit('two');
      const abort = new AbortController();
      let launches = 0;
      const launch = async ({ signal }) => {
        launches++;
        return {
          open: async () => {},
          read: async () => {
            if (cancel) abort.abort();
            return { origin: config.origin, items: [{ role: 'heading', name: 'Synthetic title' }] };
          },
          close: browserCloser(
            {
              close() {
                return Promise.reject(Error('private cleanup details'));
              },
            },
            () => {},
            signal,
          ),
        };
      };
      const run = createPoolRunner((f, c, options) =>
        workOnce(f, c, { ...options, launch, capacity: 1 }),
      );
      await assert.rejects(run(fleet, config, { signal: abort.signal }), {
        code: 'BROWSER_CLEANUP_FAILED',
      });
      assert.equal(launches, 1);
      assert.equal(fleet.status('two').state, 'queued');
      assert.equal(fleet.status('one').state, 'unknown');
    },
  );
test('cleanup failure before backend publication is not converted to an ordinary task failure', async (t) => {
  const { fleet, config, submit } = fixture(t);
  submit('one');
  await assert.rejects(
    workOnce(fleet, config, {
      capacity: 1,
      launch: async () => {
        throw Object.assign(Error('opaque'), { code: 'BROWSER_CLEANUP_FAILED' });
      },
    }),
    { code: 'BROWSER_CLEANUP_FAILED' },
  );
  assert.equal(fleet.status('one').state, 'unknown');
});

test('only a real launch attempt is classified as an unconfirmed launch', async (t) => {
  let calls = 0;
  t.mock.method(chromium, 'launch', async () => {
    calls++;
    throw Error('private launch stderr');
  });
  await assert.rejects(
    launchFixture({ origin: 'http://127.0.0.1:9999' }),
    (e) => e.code === 'BROWSER_LAUNCH_FAILED' && !e.message.includes('private launch'),
  );
  assert.equal(calls, 1);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(launchFixture({ origin: 'http://127.0.0.1:9999', signal: abort.signal }), {
    name: 'AbortError',
  });
  await assert.rejects(launchFixture({ origin: 'https://invalid.example' }));
  assert.equal(calls, 1);
});
test('fatal lifecycle metadata survives sanitization while uncertain effects retain priority', async () => {
  const { safeError } = await import('../src/platform/failures.js');
  const raw = Object.assign(Error('private stderr'), { code: 'BROWSER_CLEANUP_FAILED' });
  const cancelled = safeError(raw, { cancelled: true });
  assert.equal(cancelled.code, 'BROWSER_CLEANUP_FAILED');
  assert.equal(cancelled.details.workerTerminationRequired, true);
  assert(!cancelled.message.includes('stderr'));
  const unknown = safeError(raw, { unknown: true, cancelled: true });
  assert.equal(unknown.code, 'OPERATION_OUTCOME_UNKNOWN');
  assert.equal(unknown.details.mayHaveExecuted, true);
  assert.equal(unknown.details.lifecycleFailure, 'BROWSER_CLEANUP_FAILED');
  assert.equal(
    safeError({ code: 'OPERATION_OUTCOME_UNKNOWN' }, { cancelled: true }).code,
    'OPERATION_OUTCOME_UNKNOWN',
  );
  const repeated = safeError(unknown, { cancelled: true });
  assert.equal(repeated.code, 'OPERATION_OUTCOME_UNKNOWN');
  assert.equal(repeated.details.workerTerminationRequired, true);
});
test('standalone startup cannot mask cleanup failure as cancellation', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `import assert from 'node:assert/strict';import {mock} from 'node:test';import {pathToFileURL} from 'node:url';import {resolve} from 'node:path';
 const abort=new AbortController();let closed=0;
 mock.module(pathToFileURL(resolve('src/platform/isolated.js')).href,{namedExports:{launchIsolated:async()=>{abort.abort();return{close:async()=>{closed++;throw Error('private synthetic cleanup detail')}}}}});
 const {createIsolatedSession}=await import('./src/platform/index.js');
 const policy={tenant:'one',user:'u',agent:'a',objective:'o',readRoles:['heading'],origin:'https://positive.agentlane-fixture.org',urls:['https://positive.agentlane-fixture.org/'],expiresAt:Date.now()+30000};
 await assert.rejects(createIsolatedSession({policy,proxy:'http://egress:8080',signal:abort.signal}),e=>e.code==='BROWSER_CLEANUP_FAILED'&&e.details.workerTerminationRequired===true&&!e.message.includes('private'));
 assert.equal(closed,1);`;
  execFileSync(
    process.execPath,
    ['--experimental-test-module-mocks', '--input-type=module', '-e', script],
    { timeout: 5000, stdio: 'pipe' },
  );
});
test('pool refuses another claim after a launch attempt without an owned handle', async (t) => {
  const { fleet, config, submit } = fixture(t);
  submit('one');
  submit('two');
  const abort = new AbortController();
  let calls = 0;
  const run = createPoolRunner((f, c, options) =>
    workOnce(f, c, {
      ...options,
      capacity: 1,
      launch: async () => {
        calls++;
        abort.abort();
        throw Object.assign(Error('opaque'), { code: 'BROWSER_LAUNCH_FAILED' });
      },
    }),
  );
  await assert.rejects(run(fleet, config, { signal: abort.signal }), {
    code: 'BROWSER_LAUNCH_FAILED',
  });
  assert.equal(calls, 1);
  assert.equal(fleet.status('one').state, 'unknown');
  assert.equal(fleet.status('one').dispatched, 0);
  assert.equal(fleet.claim({ workerId: 'other', capacity: 1 }), null);
  assert.equal(fleet.status('two').state, 'queued');
});

test('another Fleet connection cannot reuse a closing claim or an unknown cleanup hold', async (t) => {
  const { fleet, config, submit } = fixture(t, 1000);
  submit('one');
  submit('two');
  const peer = openFleet(config);
  t.after(() => peer.close());
  const done = deferred(),
    closing = deferred();
  const launch = async ({ signal }) => ({
    open: async () => {},
    read: async () => ({
      origin: config.origin,
      items: [{ role: 'heading', name: 'Provisional value' }],
    }),
    close: browserCloser(
      {
        close() {
          closing.resolve();
          return done.promise;
        },
      },
      () => {},
      signal,
    ),
  });
  const pending = workOnce(fleet, config, { launch, capacity: 1 });
  const rejected = assert.rejects(pending, { code: 'BROWSER_CLEANUP_FAILED' });
  await closing.promise;
  assert.equal(peer.status('one').state, 'running');
  assert.equal(peer.status('one', { includePrivate: true }).result, null);
  assert.equal(peer.claim({ workerId: 'peer', capacity: 1 }), null);
  // The heartbeat must continue after browser cancellation starts teardown.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(peer.claim({ workerId: 'peer', capacity: 1 }), null);
  assert.equal(peer.status('one').state, 'running');
  done.reject(Error('controlled close failure'));
  await rejected;
  const held = peer.status('one');
  assert.equal(held.state, 'unknown');
  assert.equal(held.dispatched, 1);
  assert.equal(peer.status('one', { includePrivate: true }).result, null);
  assert.equal(peer.claim({ workerId: 'peer', capacity: 1 }), null);
  // This fixture supplies a simulated independent process-termination receipt.
  const terminationVerified = true;
  assert(terminationVerified);
  peer.control('reconcile', {
    id: 'one',
    outcome: 'failed',
    attempt: held.attempt,
    epoch: held.epoch,
    evidenceDigest: 'a'.repeat(64),
  });
  const next = peer.claim({ workerId: 'peer', capacity: 1 });
  assert.equal(next.id, 'two');
  peer.finish(next, 'failed');
});
test('cancellation while cleanup is pending fences provisional output after cleanup joins', async (t) => {
  const { fleet, config, submit } = fixture(t);
  submit('one');
  const peer = openFleet(config);
  t.after(() => peer.close());
  const done = deferred(),
    closing = deferred();
  const launch = async ({ signal }) => ({
    open: async () => {},
    read: async () => ({
      origin: config.origin,
      items: [{ role: 'heading', name: 'Provisional value' }],
    }),
    close: browserCloser(
      {
        close() {
          closing.resolve();
          return done.promise;
        },
      },
      () => {},
      signal,
    ),
  });
  const pending = workOnce(fleet, config, { launch, capacity: 1 });
  await closing.promise;
  peer.control('cancel', { id: 'one' });
  done.resolve();
  assert.equal((await pending).state, 'unknown');
  assert.equal(peer.status('one', { includePrivate: true }).result, null);
});

test('cleanup failure remains visible after an earlier pool failure starts shutdown', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pool-fatal-priority-'));
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://positive.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'fleet'),
    capacity: 2,
    paths: ['/'],
  });
  const fleet = openFleet(config, { init: true });
  t.after(() => {
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  let attempts = 0;
  const started = deferred();
  const run = createPoolRunner(async (_, __, { signal }) => {
    if (attempts++ === 0) {
      started.resolve();
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      throw Object.assign(Error('opaque'), { code: 'BROWSER_CLEANUP_FAILED' });
    }
    await started.promise;
    throw Error('initial controlled pool failure');
  });
  await assert.rejects(run(fleet, config), { code: 'BROWSER_CLEANUP_FAILED' });
});

test('standalone startup retains uncertain-effect priority alongside cleanup failure', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `import assert from 'node:assert/strict';import {mock} from 'node:test';import {pathToFileURL} from 'node:url';import {resolve} from 'node:path';
 mock.module(pathToFileURL(resolve('src/platform/isolated.js')).href,{namedExports:{launchIsolated:async()=>({close:async()=>{throw Error('private synthetic cleanup detail')}})}});
 mock.module(pathToFileURL(resolve('src/platform/session.js')).href,{namedExports:{executionSession:()=>{throw Object.assign(Error('private original detail'),{code:'OPERATION_OUTCOME_UNKNOWN',details:{mayHaveExecuted:true}})}}});
 const {createIsolatedSession}=await import('./src/platform/index.js');
 const policy={tenant:'one',user:'u',agent:'a',objective:'o',readRoles:['heading'],origin:'https://positive.agentlane-fixture.org',urls:['https://positive.agentlane-fixture.org/'],expiresAt:Date.now()+30000};
 await assert.rejects(createIsolatedSession({policy,proxy:'http://egress:8080'}),e=>e.code==='OPERATION_OUTCOME_UNKNOWN'&&e.details.mayHaveExecuted===true&&e.details.lifecycleFailure==='BROWSER_CLEANUP_FAILED'&&e.details.workerTerminationRequired===true&&!e.message.includes('private'));`;
  execFileSync(
    process.execPath,
    ['--experimental-test-module-mocks', '--input-type=module', '-e', script],
    { timeout: 5000, stdio: 'pipe' },
  );
});
