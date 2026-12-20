import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, linkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFleet, validateConfig, workOnce } from '../src/platform/worker.js';
import { openEventLedger, exampleManifests } from '../examples/recurring-events.mjs';
const event = (eventId, title = 'Same title', venue = 'North Hall', date = '2026-12-21') => ({
  eventId,
  title,
  venue,
  date,
});
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'recurring-events-')),
    directory = join(root, 'ledger');
  mkdirSync(directory, { mode: 0o700 });
  const config = validateConfig({
    tenant: 'fixture',
    origin: 'https://www.wikipedia.org',
    proxy: 'http://egress:8080',
    directory: join(root, 'queue'),
    capacity: 2,
    paths: ['/events', '/other'],
  });
  const fleet = openFleet(config, { init: true });
  const ledger = openEventLedger({ directory, config });
  t.after(() => {
    ledger.close();
    fleet.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, directory, config, fleet, ledger };
}
function manifest(sequence, jobs = 2) {
  return {
    id: 'batch_' + sequence,
    sequence,
    jobs: Array.from({ length: jobs }, (_, i) => ({
      id: 'occurrence_' + sequence + '_' + i,
      path: i ? '/other' : '/events',
    })),
  };
}
function observation(records) {
  let n = 0;
  return {
    origin: 'https://www.wikipedia.org',
    truncated: false,
    groupSizes: records.map(() => 4),
    items: records.flatMap((r) =>
      [
        ['heading', r.title],
        ['text', 'Event ID ' + r.eventId],
        ['text', 'Date ' + r.date],
        ['text', 'Venue ' + r.venue],
      ].map(([role, name]) => ({ role, name, ref: (++n).toString(16).padStart(32, '0') })),
    ),
  };
}
async function collect(fixture, records) {
  return workOnce(fixture.fleet, fixture.config, {
    capacity: 1,
    launch: async () => ({
      async open() {},
      async read() {
        return observation(records);
      },
      async close() {},
    }),
  });
}
test('two finite batches preserve receipts, repeated titles and monotonic event updates', async (t) => {
  const f = setup(t),
    one = manifest(1),
    two = manifest(2);
  assert.equal(f.ledger.batch(f.fleet, one).state, 'pending');
  await collect(f, [event('e1'), event('e2')]);
  await collect(f, [event('e1')]);
  const first = f.ledger.batch(f.fleet, one);
  assert.equal(first.state, 'committed');
  assert.equal(f.ledger.events().length, 2);
  assert.equal(f.ledger.receipts().length, 2);
  assert.equal(f.ledger.batch(f.fleet, two).state, 'pending');
  await collect(f, [event('e1', 'Same title', 'South Hall', '2026-12-20')]);
  await collect(f, [event('e3')]);
  f.ledger.batch(f.fleet, two);
  assert.equal(f.ledger.events().length, 3);
  assert.equal(f.ledger.events().find((e) => e.eventId === 'e1').venue, 'South Hall');
  assert.equal(f.ledger.events().find((e) => e.eventId === 'e1').sequence, 2);
  assert.equal(f.ledger.receipts().length, 4);
  assert.equal(f.ledger.batch(f.fleet, one).reused, true);
  assert.equal(f.ledger.events().find((e) => e.eventId === 'e1').sequence, 2);
  assert.equal(f.fleet.claim({ workerId: 'no-extra' }), null);
  assert.equal(exampleManifests().length, 2);
});
test('partial per-job submission retries identical IDs without pretending atomicity', async (t) => {
  const f = setup(t),
    m = manifest(1);
  const submit = f.fleet.submit.bind(f.fleet);
  let calls = 0;
  f.fleet.submit = (job) => {
    if (++calls === 2) throw Object.assign(Error('QUEUE_FULL'), { code: 'QUEUE_FULL' });
    return submit(job);
  };
  assert.throws(() => f.ledger.batch(f.fleet, m), /QUEUE_FULL/);
  assert.equal(f.fleet.stats().states.queued, 1);
  f.fleet.submit = submit;
  assert.equal(f.ledger.batch(f.fleet, m).state, 'pending');
  assert.equal(f.fleet.stats().states.queued, 2);
  await collect(f, [event('e1')]);
  await collect(f, [event('e2')]);
  assert.equal(f.ledger.batch(f.fleet, m).state, 'committed');
  assert.equal(f.ledger.receipts().length, 2);
  assert.throws(
    () => f.ledger.batch(f.fleet, { ...m, jobs: [{ ...m.jobs[0], path: '/other' }] }),
    /BATCH_CONFLICT/,
  );
});
test('conflicting within-batch data publishes neither events nor partial receipts', async (t) => {
  const f = setup(t),
    m = manifest(1);
  f.ledger.batch(f.fleet, m);
  await collect(f, [event('e1', 'Same title', 'North')]);
  await collect(f, [event('e1', 'Same title', 'South')]);
  assert.throws(() => f.ledger.batch(f.fleet, m), /EVENT_CONFLICT/);
  assert.deepEqual(f.ledger.events(), []);
  assert.deepEqual(f.ledger.receipts(), []);
  assert.equal(f.ledger.audit().retainedReceipts, 2);
});
test('unknown and cancelled outcomes block without reconciliation or reissue', (t) => {
  const f = setup(t),
    m = manifest(1);
  f.ledger.batch(f.fleet, m);
  const lease = f.fleet.claim({ workerId: 'fixture' });
  f.fleet.dispatched(lease);
  f.fleet.control('cancel', { id: lease.id });
  assert.equal(f.fleet.status(lease.id).state, 'unknown');
  assert.throws(() => f.ledger.batch(f.fleet, m), /BATCH_BLOCKED/);
  assert.deepEqual(f.ledger.events(), []);
  assert.equal(f.fleet.status(lease.id).state, 'unknown');
  assert.equal(f.fleet.timeline(lease.id).filter((e) => e.state === 'dispatched').length, 1);
  assert.throws(() => f.ledger.batch(f.fleet, manifest(2)), /BATCH_ORDER/);
});
test('concurrent writers, symlinks, hardlinks and forgotten queue receipts fail closed', async (t) => {
  const f = setup(t),
    m = manifest(1, 1);
  assert.throws(() => openEventLedger({ directory: f.directory, config: f.config }));
  f.ledger.batch(f.fleet, m);
  await collect(f, [event('e1')]);
  f.fleet.cleanup({ before: Date.now() + 0 }); // A later explicit cutoff is used below without clock assumptions.
  f.fleet.db.prepare('DELETE FROM jobs WHERE id=?').run(m.jobs[0].id);
  assert.throws(() => f.ledger.batch(f.fleet, m), /RECEIPT_MISSING/);
  assert.equal(f.fleet.status(m.jobs[0].id), null);
  f.ledger.close();
  const path = join(f.directory, 'events.sqlite'),
    alias = join(f.root, 'alias');
  linkSync(path, alias);
  assert.throws(
    () => openEventLedger({ directory: f.directory, config: f.config }),
    /PRIVATE_LEDGER_REQUIRED/,
  );
  unlinkSync(alias);
  const linked = join(f.root, 'linked');
  symlinkSync(f.directory, linked);
  assert.throws(
    () => openEventLedger({ directory: linked, config: f.config }),
    /PRIVATE_LEDGER_REQUIRED/,
  );
});

test('actual crash at submission intent cannot reissue a missing receipt', async (t) => {
  const { spawn } = await import('node:child_process'),
    { once } = await import('node:events');
  const f = setup(t),
    m = manifest(1, 1);
  f.ledger.close();
  const script = `import {openFleet} from './src/platform/worker.js';import {openEventLedger} from './examples/recurring-events.mjs';const config=JSON.parse(process.argv[1]);const fleet=openFleet(config);const ledger=openEventLedger({directory:process.argv[2],config});fleet.submit=()=>{process.send('reserved');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);throw Error('stopped');};ledger.batch(fleet,JSON.parse(process.argv[3]));`;
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify(f.config), f.directory, JSON.stringify(m)],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await once(child, 'message', { signal: AbortSignal.timeout(10000) });
  const exit = once(child, 'exit');
  child.kill('SIGKILL');
  await exit;
  const ledger = openEventLedger({ directory: f.directory, config: f.config });
  try {
    assert.throws(() => ledger.batch(f.fleet, m), /RECEIPT_MISSING/);
    assert.deepEqual(f.fleet.stats().states, {});
  } finally {
    ledger.close();
  }
});
test('CLI emits summary metadata and fixed diagnostics without record content', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const f = setup(t),
    m = manifest(1, 1);
  f.ledger.close();
  const cfg = join(f.root, 'config.json'),
    manifestPath = join(f.root, 'manifest.json');
  writeFileSync(cfg, JSON.stringify(f.config), { mode: 0o600 });
  writeFileSync(manifestPath, JSON.stringify(m), { mode: 0o600 });
  let stdout = execFileSync(
    process.execPath,
    ['examples/recurring-events-cli.mjs', cfg, f.directory, manifestPath],
    { encoding: 'utf8' },
  );
  assert.equal(JSON.parse(stdout).state, 'pending');
  await collect(f, [event('private_event', 'PRIVATE TITLE')]);
  stdout = execFileSync(
    process.execPath,
    ['examples/recurring-events-cli.mjs', cfg, f.directory, manifestPath],
    { encoding: 'utf8' },
  );
  assert.equal(JSON.parse(stdout).state, 'committed');
  assert(!stdout.includes('PRIVATE'));
  assert(!stdout.includes('private_event'));
  writeFileSync(manifestPath, JSON.stringify({ ...m, id: 'PRIVATE INVALID INPUT' }), {
    mode: 0o600,
  });
  const { spawnSync } = await import('node:child_process');
  const failure = spawnSync(
    process.execPath,
    ['examples/recurring-events-cli.mjs', cfg, f.directory, manifestPath],
    { encoding: 'utf8' },
  );
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, '');
  assert(!failure.stderr.includes('PRIVATE'));
  assert(!failure.stderr.includes('private_event'));
});

test('cancelled occurrences and invalid date evidence cannot publish a batch', async (t) => {
  const cancelled = setup(t),
    m = manifest(1, 1);
  cancelled.ledger.batch(cancelled.fleet, m);
  cancelled.fleet.control('cancel', { id: m.jobs[0].id });
  assert.throws(() => cancelled.ledger.batch(cancelled.fleet, m), /BATCH_BLOCKED/);
  assert.deepEqual(cancelled.ledger.events(), []);
  assert.equal(cancelled.fleet.status(m.jobs[0].id).state, 'cancelled');
  const malformed = setup(t);
  malformed.ledger.batch(malformed.fleet, m);
  await collect(malformed, [event('e1', 'Same title', 'North Hall', '2026-02-30')]);
  assert.throws(() => malformed.ledger.batch(malformed.fleet, m), /INVALID_RECEIPT/);
  assert.deepEqual(malformed.ledger.events(), []);
  assert.equal(malformed.ledger.audit().retainedReceipts, 1);
});
test('manifest bounds and cross-batch occurrence reuse fail before new submission', async (t) => {
  const f = setup(t);
  assert.throws(
    () =>
      f.ledger.batch(f.fleet, {
        ...manifest(1),
        jobs: Array(17).fill({ id: 'j', path: '/events' }),
      }),
    /INVALID_BATCH/,
  );
  assert.throws(
    () => f.ledger.batch(f.fleet, { ...manifest(1, 1), jobs: [{ id: 'j', path: '/ungranted' }] }),
    /INVALID_BATCH/,
  );
  const m = manifest(1, 1);
  f.ledger.batch(f.fleet, m);
  await collect(f, [event('e1')]);
  f.ledger.batch(f.fleet, m);
  assert.throws(
    () => f.ledger.batch(f.fleet, { id: 'batch_2', sequence: 2, jobs: m.jobs }),
    /OCCURRENCE_REUSED/,
  );
  assert.equal(f.ledger.receipts().length, 1);
});
