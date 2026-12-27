import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Fleet } from '../src/platform/fleet.js';

const hash = 'a'.repeat(64);
const source = `
import { existsSync } from 'node:fs';
import { Fleet } from ${JSON.stringify(new URL('../src/platform/fleet.js', import.meta.url).href)};
const [directory, role, gate] = process.argv.slice(1);
const fleet = new Fleet(directory, 'crash-commit', '${hash}');
const exec = fleet.db.exec.bind(fleet.db);
let armed = false;
fleet.db.exec = (sql) => {
  if (armed && sql === 'COMMIT') {
    armed = false;
    const row = fleet.db.prepare('SELECT state,expires,result FROM jobs WHERE id=?').get('job');
    process.send({ kind: 'staged', state: row.state, expires: row.expires, result: row.result !== null });
    const deadline = performance.now() + 5000;
    const sleep = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(gate)) {
      if (performance.now() >= deadline) throw Error('Commit gate timed out');
      Atomics.wait(sleep, 0, 0, 5);
    }
    process.send({ kind: 'committing' });
  }
  return exec(sql);
};
process.on('message', ({ operation, lease }) => {
  try {
    if (operation === 'probe') {
      fleet.db.exec('PRAGMA busy_timeout=0');
      try { fleet.status('job'); process.send({ kind: 'probe', blocked: false }); }
      catch (error) { process.send({ kind: 'probe', blocked: (error.errcode & 0xff) === 5, code: error.code }); }
      return;
    }
    fleet.db.exec('PRAGMA busy_timeout=5000');

    if (role === 'writer') armed = true;
    else process.send({ kind: 'control-entered' });
    const result = operation === 'finish' ? fleet.finish(lease, 'succeeded', { value: 'provisional' })
      : operation === 'heartbeat' ? fleet.heartbeat(lease)
      : fleet.control('cancel', { id: 'job' });
    process.send({ kind: 'done', result });
  } catch (error) { process.send({ kind: 'error', code: error.code, message: error.message }); }
});
process.send({ kind: 'ready' });
`;
async function peer(directory, role, gate, cleanups) {
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', source, directory, role, gate],
    {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  let stderr = '';
  child.stderr.on('data', (data) => {
    stderr += data;
  });
  const kill = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  };
  cleanups.push(kill);
  const receive = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      return await Promise.race([
        once(child, 'message', { signal: controller.signal }).then(([message]) => message),
        once(child, 'exit', { signal: controller.signal }).then(() => {
          throw Error(stderr);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  assert.equal((await receive()).kind, 'ready');
  return { send: (message) => child.send(message), receive, kill };
}

for (const operation of ['finish', 'heartbeat'])
  test(
    `a killed ${operation} COMMIT cannot publish provisional results or extend a lease`,
    { timeout: 20000 },
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'fleet-crash-commit-'));
      const directory = join(root, 'queue'),
        gate = join(root, 'commit');
      const fleet = Fleet.init(directory, 'crash-commit', hash, { leaseMs: 5000 });
      const cleanups = [];
      t.after(async () => {
        await Promise.all(cleanups.map((close) => close()));
        fleet.close();
        rmSync(root, { recursive: true, force: true });
      });
      const writer = await peer(directory, 'writer', gate, cleanups);
      const operator = await peer(directory, 'operator', gate, cleanups);
      fleet.submit({ id: 'job', payload: {}, resources: ['shared'] });
      const lease = fleet.claim({ workerId: 'owner' });
      if (operation === 'finish') fleet.dispatched(lease);
      const prior = fleet.db.prepare('SELECT expires FROM jobs WHERE id=?').get('job').expires;
      await delay(10);
      const staged = writer.receive();
      writer.send({ operation, lease });
      const provisional = await staged;
      assert.equal(provisional.kind, 'staged');
      assert.equal(provisional.state, operation === 'finish' ? 'succeeded' : 'running');
      assert.equal(provisional.result, operation === 'finish');
      if (operation === 'heartbeat') assert(provisional.expires > prior);
      fleet.db.exec('BEGIN');
      try {
        assert.equal(fleet.status('job').state, 'running');
        assert.equal(fleet.status('job', { includePrivate: true }).result, null);
        const committing = writer.receive();
        writeFileSync(gate, '');
        assert.equal((await committing).kind, 'committing');
        // COMMIT takes a pending lock before waiting for our existing reader.
        // A fresh read's refusal proves the child reached SQLite's commit path.
        const pendingDeadline = performance.now() + 2000;
        for (;;) {
          const pending = operator.receive();
          operator.send({ operation: 'probe' });
          const read = await pending;
          assert.equal(read.kind, 'probe');
          if (read.blocked) break;
          assert(performance.now() < pendingDeadline, 'Writer must reach its blocked COMMIT');
          await delay(5);
        }

        let cancelled;
        if (operation === 'finish') {
          const entered = operator.receive();
          operator.send({ operation: 'cancel' });
          assert.equal((await entered).kind, 'control-entered');
          cancelled = operator.receive();
        }
        await writer.kill();
        fleet.db.exec('ROLLBACK');
        if (cancelled) assert.equal((await cancelled).kind, 'done');
      } finally {
        try {
          fleet.db.exec('ROLLBACK');
        } catch {
          /* Already released. */
        }
      }
      const reopened = new Fleet(directory, 'crash-commit', hash);
      try {
        assert.equal(reopened.status('job', { includePrivate: true }).result, null);
        if (operation === 'finish') {
          assert.equal(reopened.status('job').state, 'unknown');
          assert.throws(() => reopened.finish(lease, 'succeeded'), { code: 'STALE_LEASE' });
          assert.deepEqual(
            reopened.timeline('job').map((event) => event.state),
            ['queued', 'running', 'dispatched', 'unknown'],
          );
          assert.equal(reopened.monitoring().events.succeeded, 0);
          assert.equal(reopened.claim({ workerId: 'replacement' }), null);
        } else {
          assert.equal(
            reopened.db.prepare('SELECT expires FROM jobs WHERE id=?').get('job').expires,
            prior,
          );
          await delay(Math.max(0, prior - Date.now()) + 20);
          const replacement = reopened.claim({ workerId: 'replacement' });
          assert.notEqual(replacement.attempt, lease.attempt);
          assert.equal(replacement.deadline, lease.deadline);
          assert.throws(() => reopened.finish(lease, 'succeeded'), { code: 'STALE_LEASE' });
          reopened.finish(replacement, 'succeeded');
        }
      } finally {
        reopened.close();
      }
    },
  );
