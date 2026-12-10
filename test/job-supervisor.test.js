import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionQueue } from '../src/execution-queue.js';
import { attentionControl } from '../src/attention-control.js';

const cases = [
  { adapter: 'terminal', operation: 'shell_run', rapid: false },
  { adapter: 'terminal', operation: 'shell_run', rapid: true },
  { adapter: 'browser', operation: 'screenshot', rapid: true },
];
for (const { adapter, operation, rapid } of cases)
  test(`${adapter} claim contention respects ${rapid ? 'a completed pause and resume' : 'an active pause'}`, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'agentlane-claim-'));
    const queue = new ExecutionQueue(join(root, 'queue'), 'fixture', 'fixture', true);
    const gate = join(root, 'writer-held');
    const id = randomUUID();
    queue.submit(id, 'one dispatch');
    const worker = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { existsSync } from 'node:fs';
        import { AttentionFirewall } from './src/attention-firewall.js';
        import { ExecutionQueue } from './src/execution-queue.js';
        import { supervise } from './src/job-supervisor.js';
        const [directory, gate] = process.argv.slice(1);
        const queue = ExecutionQueue.openForOperator(directory);
        const firewall = new AttentionFirewall(${JSON.stringify(adapter)}, {
          directory,
          free: () => 1024 ** 3,
          policy: () => ({ allowExpensive: true, unitsPerSecond: 40 }),
        });
        const claim = queue.claim.bind(queue);
        queue.claim = () => {
          queue.claim = claim;
          process.send('admitted');
          const gateWait = new Int32Array(new SharedArrayBuffer(4));
          const deadline = performance.now() + 4000;
          while (!existsSync(gate)) {
            if (performance.now() >= deadline) throw Error('Writer did not acquire the lock');
            Atomics.wait(gateWait, 0, 0, 5);
          }
          process.send('claiming');
          return claim();
        };
        const inspect = firewall.inspect.bind(firewall);
        firewall.inspect = (operation) => {
          const decision = inspect(operation);
          if (decision === 'suspended') process.send('suspended');
          return decision;
        };
        const returnUnstarted = queue.returnUnstarted.bind(queue);
        queue.returnUnstarted = (job) => {
          const result = returnUnstarted(job);
          process.send('returned');
          return result;
        };
        await supervise(queue, firewall, ${JSON.stringify(operation)}, async (job) => {
          process.send({ dispatched: job.script });
          return { state: 'completed', result: null };
        });
        process.disconnect();
      `,
        queue.directory,
        gate,
      ],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    const exit = once(worker, 'exit');
    t.after(async () => {
      worker.kill('SIGKILL');
      await exit;
      queue.close();
      rmSync(root, { recursive: true, force: true });
    });
    const next = async () =>
      (await once(worker, 'message', { signal: AbortSignal.timeout(7000) }))[0];
    assert.equal(await next(), 'admitted');
    let interruptedAt;
    queue.db.exec('BEGIN IMMEDIATE');
    try {
      const claiming = next();
      writeFileSync(gate, '');
      assert.equal(await claiming, 'claiming');
      attentionControl('pause', queue.directory);
      if (rapid) attentionControl('resume', queue.directory);
      interruptedAt = performance.now();
    } finally {
      queue.db.exec('COMMIT');
    }
    assert.equal(await next(), 'returned');
    const fencedMs = performance.now() - interruptedAt;
    if (!rapid) assert.equal(await next(), 'suspended');
    assert.equal(queue.status(id).state, 'queued');
    const dispatched = next();
    if (!rapid) attentionControl('resume', queue.directory);
    assert.deepEqual(await dispatched, { dispatched: 'one dispatch' });
    if (rapid)
      t.diagnostic(
        JSON.stringify({ adapter, fencedMs, dispatchedMs: performance.now() - interruptedAt }),
      );
    const deadline = performance.now() + 5000;
    while (queue.status(id).state === 'running' && performance.now() < deadline) await delay(10);
    assert.equal(queue.status(id).state, 'completed');
    assert.equal(queue.hasWork(), false);
  });
