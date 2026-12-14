import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionQueue } from '../src/execution-queue.js';
import { configSchema, execution } from '../src/managed-config.js';
import { admissionTarget } from '../src/managed-admission.js';
import { managedBackend } from '../src/managed-backend.js';
import { superviseManaged } from '../src/managed-supervision.js';
import { publishReceipt, readReceipt } from '../src/attempt-receipt.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { psi, verifyGroup } from '../src/managed-resources.js';

const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'managed-fixture-'));
  const queue = new ExecutionQueue(join(root, 'queue'), 'fixture', 'fixture', true, 'managed');
  t.after(() => {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  });
  const config = configSchema.parse({
    profiles: { node: { command: process.execPath, cwd: root } },
    admission: { windowMs: 200, launchIntervalMs: 50, max: 2, reserveBytes: 64 * 1024 ** 2 },
  });
  return { root, queue, config };
};
async function until(fn) {
  for (let i = 0; i < 250; i++) {
    const result = fn();
    if (result) return result;
    await delay(20);
  }
  throw Error('Managed fixture timed out.');
}
test('batch submission is atomic, deduplicated, supports more than 512 rows and paginates', (t) => {
  const { queue } = fixture(t);
  const rows = Array.from({ length: 600 }, () => ({ id: randomUUID(), script: 'fixture' }));
  assert.throws(
    () => queue.submitBatch([...rows, { id: rows[0].id, script: 'conflict' }]),
    /different instructions/,
  );
  assert.deepEqual(queue.counts(), {});
  queue.submitBatch(rows);
  queue.submitBatch(rows);
  assert.deepEqual(queue.counts(), { queued: 600 });
  const first = queue.list();
  assert.equal(first.length, 512);
  assert.equal(queue.list(first.at(-1).cursor).length, 88);
});
test('managed queue enforces admission pause, resource eligibility and stale run fences', (t) => {
  const { queue } = fixture(t);
  const ids = [randomUUID(), randomUUID()];
  queue.submitBatch([
    { id: ids[0], script: 'a', resources: ['browser', 'provider'], priority: 5 },
    { id: ids[1], script: 'b' },
  ]);
  queue.pauseAdmissions(true);
  assert.equal(queue.claim([]), undefined);
  queue.pauseAdmissions(false);
  const b = queue.claim(['provider']);
  assert.equal(b.id, ids[1]);
  queue.returnUnstarted(b);
  const next = queue.claim(['browser']);
  queue.finish(b, null, 'completed');
  assert.equal(queue.status(next.id).state, 'running');
  queue.control(next.id, 'cancel');
  queue.returnUnstarted(next);
  assert.equal(queue.status(next.id).state, 'cancelled');
});
test('profile expansion preserves prompt boundaries and rejects NUL bytes', (t) => {
  const { root } = fixture(t);
  const profiles = Object.fromEntries(
    ['argv', 'claude', 'codex'].map((mode) => [
      mode,
      { mode, command: process.execPath, cwd: root, args: ['--profile-fixture'] },
    ]),
  );
  const config = configSchema.parse({ profiles });
  assert.deepEqual(execution({ profile: 'codex', input: '--do not parse' }, config).args, [
    'exec',
    '--profile-fixture',
    '--',
    '--do not parse',
  ]);
  assert.deepEqual(execution({ profile: 'claude', input: 'use $(literal)' }, config).args, [
    '--profile-fixture',
    '--print',
    '--',
    'use $(literal)',
  ]);
  assert.throws(() => execution({ profile: 'argv', input: ['\0'] }, config), /NUL/);
  assert.throws(() => execution({ profile: 'constructor', input: [] }, config), /Unknown/);
});
test('durable dispatch receipt has one winner', (t) => {
  const { root } = fixture(t);
  assert.ok(publishReceipt(root, 'gate', { revoked: true }, true));
  assert.equal(publishReceipt(root, 'gate', { pid: 42 }, true), false);
  assert.deepEqual(readReceipt(root, 'gate'), { revoked: true });
});
test('adaptive target obeys bounds, pressure and maturity independently of enforcement', () => {
  const policy = { mode: 'adaptive', max: 6 };
  const sample = { pressure: 'healthy', active: 3, waiting: true, mature: true, successes: 2 };
  assert.deepEqual(admissionTarget(policy, { target: 3, healthy: 1 }, sample), {
    target: 4,
    healthy: 0,
  });
  assert.deepEqual(
    admissionTarget(policy, { target: 3, healthy: 1 }, { ...sample, mature: false }),
    { target: 3, healthy: 1 },
  );
  assert.deepEqual(
    admissionTarget(policy, { target: 5, healthy: 1 }, { ...sample, pressure: 'critical' }),
    { target: 3, healthy: 0 },
  );
  assert.deepEqual(
    admissionTarget(
      { ...policy, mode: 'fixed' },
      { target: 5 },
      { ...sample, pressure: 'critical' },
    ),
    { target: 6, healthy: 0 },
  );
  assert.equal(psi('some avg10=7.17 avg60=1.32 avg300=0.50 total=899'), 7.17);
  assert.throws(() => psi('full avg10=1.00'), /Missing/);
  assert.throws(() => verifyGroup('/agentlane-no-such-cgroup', {}), { code: 'ENOENT' });
});
test('managed supervisor holds live reservations, skips blocked resources and gates pressure', async (t) => {
  const { queue, config } = fixture(t);
  config.resources.chrome = 1;
  const ids = Array.from({ length: 3 }, () => randomUUID());
  queue.submitBatch(
    ids.map((id, i) => ({ id, script: 'fixture', resources: i < 2 ? ['chrome'] : [] })),
  );
  const live = new Set(),
    released = new Set(),
    launches = [];
  let safe = false,
    stopped = false;
  const worker = superviseManaged(
    queue,
    new AttentionFirewall('terminal', { directory: queue.directory }),
    {
      config,
      execute: (job) => job,
      backend: {
        observe: () => ({ available: safe ? 1024 ** 3 : 0 }),
        launch: (job) => {
          launches.push(job.id);
          live.add(job.id);
        },
        inspect: (job) =>
          live.has(job.id) && !released.has(job.id)
            ? { alive: true }
            : { state: 'completed', result: { verified: true } },
        forget: () => {},
      },
    },
    () => stopped,
  );
  try {
    await delay(250);
    assert.deepEqual(launches, []);
    safe = true;
    await until(() => launches.length === 2);
    assert.deepEqual(launches, [ids[0], ids[2]]);
    released.add(ids[0]);
    await until(() => launches.length === 3);
    assert.equal(launches[2], ids[1]);
  } finally {
    stopped = true;
    await worker;
  }
});
test(
  'macOS launch receipts survive coordinator replacement, preserve unknown exits and prevent late replay',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { queue, config, root } = fixture(t);
    let backend = await managedBackend(queue, config);
    const label = join(root, 'ledger');
    const run = (code, check) =>
      execution({ profile: 'node', input: ['-e', code], stdoutSha256: check }, config);
    const id = randomUUID();
    const check = createHash('sha256').update('verified').digest('hex');
    queue.submit(id, 'fixture');
    const task = queue.claim([]);
    backend.launch(
      task,
      run(
        `require('fs').appendFileSync(${JSON.stringify(label)},'a');setTimeout(()=>process.stdout.write('verified'),650)`,
        check,
      ),
    );
    await until(() => readReceipt(join(queue.directory, task.run), 'dispatch'));
    backend = await managedBackend(queue, config);
    const status = await until(() => {
      const value = backend.inspect(task);
      return !value.alive && value;
    });
    assert.equal(status.state, 'completed');
    assert.equal(status.result.verified, true);
    queue.finish(task, status.result, status.state);
    backend.forget(task);
    assert.equal(readFileSync(label, 'utf8'), 'a');
    const second = queue.submit(randomUUID(), 'fixture');
    const unstarted = queue.claim([]);
    assert.equal(backend.inspect(unstarted).state, 'unstarted');
    queue.returnUnstarted(unstarted);
    backend.forget(unstarted);
    const uncertain = queue.claim([]);
    backend.launch(uncertain, run("process.kill(process.ppid,'SIGKILL')"));
    const resolution = await until(() => {
      try {
        const value = backend.inspect(uncertain);
        return !value.alive && value;
      } catch (error) {
        // Darwin can briefly refuse a visibility probe during orphan teardown.
        if (error.code !== 'EPERM') throw error;
        return false;
      }
    });
    assert.equal(resolution.state, 'outcome_unknown');
    queue.finish(uncertain, resolution.result, resolution.state);
    backend.forget(uncertain);
    assert.equal(queue.status(second.id).state, 'outcome_unknown');
    assert.equal(queue.hasWork(), false);
  },
);

test(
  'an opted-in cancellation escalates only the owned macOS attempt',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { queue, config, root } = fixture(t);
    config.profiles.node.cancelGraceMs = 1000;
    const id = randomUUID();
    const marker = join(root, 'ready');
    const backend = await managedBackend(queue, config);
    queue.submit(id, 'fixture');
    const job = queue.claim();
    backend.launch(
      job,
      execution(
        {
          profile: 'node',
          input: [
            '-e',
            `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(marker)},'ready');setTimeout(()=>{},5000)`,
          ],
        },
        config,
      ),
    );
    await until(() => {
      try {
        return readFileSync(marker, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    });
    queue.control(id, 'cancel');
    const status = await until(() => {
      try {
        const value = backend.inspect({ ...job, state: 'cancelling' });
        return !value.alive && value;
      } catch (error) {
        if (error.code !== 'EPERM') throw error;
        return false;
      }
    });
    assert.equal(status.state, 'outcome_unknown');
    queue.finish(job, status.result, status.state);
    backend.forget(job);
    assert.equal(queue.status(id).state, 'outcome_unknown');
  },
);
