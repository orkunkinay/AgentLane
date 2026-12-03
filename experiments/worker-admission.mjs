import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ExecutionQueue } from '../src/execution-queue.js';
import { supervise } from '../src/job-supervisor.js';
import { AttentionFirewall } from '../src/attention-firewall.js';

const [mode, directory] = process.argv.slice(2);
if (mode === 'worker') {
  const queue = ExecutionQueue.openForOperator(directory);
  const firewall = new AttentionFirewall('terminal', { directory });
  let admissionChecks = 0;
  const refusals = {};
  process.on('message', () => process.send({ admissionChecks, cpu: process.cpuUsage(), refusals }));
  process.send('ready');
  await supervise(
    queue,
    {
      suspension: () => firewall.suspension(),
      inspect(operation) {
        admissionChecks++;
        const decision = firewall.inspect(operation);
        if (decision !== 'allowed') refusals[decision] = (refusals[decision] ?? 0) + 1;
        return decision;
      },
    },
    'shell_run',
    async () => ({
      state: 'completed',
      result: { started: performance.timeOrigin + performance.now() },
    }),
  );
  process.disconnect();
} else {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-admission-'));
  const queue = new ExecutionQueue(join(root, 'queue'), 'fixture', 'fixture', true);
  const worker = fork(fileURLToPath(import.meta.url), ['worker', queue.directory]);
  async function sample() {
    const message = once(worker, 'message', { signal: AbortSignal.timeout(5000) });
    worker.send('sample');
    return (await message)[0];
  }
  try {
    const [ready] = await once(worker, 'message', { signal: AbortSignal.timeout(5000) });
    assert.equal(ready, 'ready');
    const before = await sample();
    const idleStart = performance.now();
    await delay(4200);
    const after = await sample();
    const idleMs = performance.now() - idleStart;
    const idleChecks = after.admissionChecks - before.admissionChecks;
    const startLatencyMs = [];
    for (const offset of [10, 55, 100, 145, 190, 235, 280, 325]) {
      await delay(offset);
      const id = randomUUID();
      const submitted = performance.timeOrigin + performance.now();
      queue.submit(id, 'fixture');
      const deadline = performance.now() + 5000;
      let record;
      do {
        record = queue.status(id);
        if (record.state === 'completed') break;
        await delay(10);
      } while (performance.now() < deadline);
      assert.equal(record.state, 'completed');
      startLatencyMs.push(Number((record.result.started - submitted).toFixed(2)));
    }
    const finished = await sample();
    console.log(
      JSON.stringify({
        idleMs: Math.round(idleMs),
        idleChecks,
        idleWorkerCpuMicros:
          after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system,
        startLatencyMs,
        idleRefusals: after.refusals,
        totalRefusals: finished.refusals,
      }),
    );
    if (mode === '--verify')
      assert.equal(idleChecks, 0, 'Idle queues must not consume admission checks');
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) {
      const end = once(worker, 'exit');
      worker.kill('SIGTERM');
      await end;
    }
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
}
