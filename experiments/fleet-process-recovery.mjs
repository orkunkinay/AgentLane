import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fleet } from '../src/platform/fleet.js';
import { createReportOutput } from './report-output.mjs';

const hash = 'a'.repeat(64);
if (process.argv[2] === '--worker') {
  const fleet = new Fleet(process.argv[3], 'process-recovery', hash);
  const lease = fleet.claim({ workerId: 'child' });
  if (process.argv[4] === 'dispatched') fleet.dispatched(lease);
  process.send(lease);
  process.on('message', () => {
    let code;
    try {
      fleet.finish(lease, 'succeeded');
      code = 'ACCEPTED';
    } catch (error) {
      code = error.code;
    }
    process.send({ code });
  });
} else {
  const output = createReportOutput('fleet-process-recovery');
  const root = mkdtempSync(join(tmpdir(), 'fleet-process-recovery-'));
  const children = new Set();
  const results = [];
  async function worker(dir, phase) {
    const child = fork(fileURLToPath(import.meta.url), ['--worker', dir, phase], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    children.add(child);
    const lease = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(10000) }).then(([value]) => value),
      once(child, 'exit').then(() => {
        throw Error('Worker exited before receipt');
      }),
    ]);
    return { child, lease };
  }
  async function kill(child) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    children.delete(child);
  }
  async function stale(child) {
    const receipt = once(child, 'message', { signal: AbortSignal.timeout(10000) });
    child.send('finish');
    assert.equal((await receipt)[0].code, 'STALE_LEASE');
  }
  try {
    for (const phase of ['claimed', 'dispatched']) {
      const dir = join(root, phase);
      let fleet = Fleet.init(dir, 'process-recovery', hash, { leaseMs: 100 });
      const start = Date.now();
      for (let round = 0; round < 8; round++) {
        const id = 'job' + round;
        fleet.submit({ id, payload: {}, resources: ['shared'], timeoutMs: 10000 });
        const { child, lease } = await worker(dir, phase);
        await kill(child);
        await new Promise((resolve) => setTimeout(resolve, 120));
        fleet.close();
        fleet = new Fleet(dir, 'process-recovery', hash);
        const replacement = fleet.claim({ workerId: 'replacement' });
        assert.throws(() => fleet.finish(lease, 'succeeded'), { code: 'STALE_LEASE' });
        if (phase === 'claimed') {
          assert.equal(replacement.id, id);
          assert.notEqual(replacement.attempt, lease.attempt);
          assert.equal(replacement.deadline, lease.deadline);
          fleet.finish(replacement, 'succeeded');
        } else {
          assert.equal(replacement, null);
          assert.equal(fleet.status(id).state, 'unknown');
          fleet.control('reconcile', {
            id,
            attempt: lease.attempt,
            epoch: lease.epoch,
            outcome: 'failed',
            evidenceDigest: hash,
          });
        }
      }
      results.push({
        phase,
        crashes: 8,
        elapsedMs: Date.now() - start,
        states: fleet.stats().states,
      });
      fleet.close();
    }
    for (const phase of ['claimed', 'dispatched']) {
      const dir = join(root, 'deadline-' + phase);
      let fleet = Fleet.init(dir, 'process-recovery', hash, { leaseMs: 10000 });
      try {
        fleet.submit({ id: 'deadline', payload: {}, timeoutMs: 1000 });
        const { child, lease } = await worker(dir, phase);
        await kill(child);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, lease.deadline - Date.now()) + 20),
        );
        fleet.close();
        fleet = new Fleet(dir, 'process-recovery', hash);
        assert.equal(fleet.claim({ workerId: 'late' }), null);
        assert.equal(fleet.status('deadline').state, phase === 'claimed' ? 'failed' : 'unknown');
        results.push({ phase: 'deadline-' + phase, state: fleet.status('deadline').state });
      } finally {
        fleet.close();
      }
    }
    for (const phase of ['claimed', 'dispatched']) {
      const dir = join(root, 'cancel-' + phase);
      const fleet = Fleet.init(dir, 'process-recovery', hash, { leaseMs: 10000 });
      try {
        fleet.submit({ id: 'cancelled', payload: {} });
        const { child } = await worker(dir, phase);
        fleet.control('cancel', { id: 'cancelled' });
        await stale(child);
        assert.equal(
          fleet.status('cancelled').state,
          phase === 'claimed' ? 'cancelled' : 'unknown',
        );
        await kill(child);
        results.push({ phase: 'cancel-' + phase, state: fleet.status('cancelled').state });
      } finally {
        fleet.close();
      }
    }
    output.write({ node: process.version, platform: process.platform, results });
    console.log(JSON.stringify({ report: output.path, results }, null, 2));
  } finally {
    for (const child of children) await kill(child);
    rmSync(root, { recursive: true, force: true });
  }
}
