import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ExecutionQueue } from '../src/execution-queue.js';

for (const kind of ['browser', 'terminal']) {
  test(`${kind} cancellation retains the worker's verified verdict`, (t) => {
    const path = mkdtempSync(join(tmpdir(), 'agentlane-cancel-'));
    const queue = new ExecutionQueue(join(path, 'queue'), 'fixture', 'fixture', true, kind);
    const operator = ExecutionQueue.openForOperator(queue.directory);
    t.after(() => {
      operator.close();
      queue.close();
      rmSync(path, { recursive: true, force: true });
    });
    const beforeClaim = randomUUID();
    assert.equal(queue.hasWork(), false);
    queue.submit(beforeClaim, 'fixture');
    assert.equal(queue.hasWork(), true);
    operator.control(beforeClaim, 'pause');
    assert.equal(queue.hasWork(), false);
    operator.control(beforeClaim, 'resume');
    assert.equal(queue.hasWork(), true);
    assert.equal(operator.control(beforeClaim, 'cancel').state, 'cancelled');
    assert.equal(queue.hasWork(), false);
    assert.equal(queue.claim(), undefined);

    const outcomes = ['completed', 'failed', 'needs_review', 'outcome_unknown', 'cancelled'];
    const observed = outcomes.map((state) => {
      const id = randomUUID();
      queue.submit(id, 'fixture');
      const job = queue.claim();
      queue.checkpoint(job, 1);
      assert.equal(operator.control(id, 'cancel').state, 'cancelling');
      queue.finish(job, { fixture: true }, state);
      const record = operator.status(id);
      assert.deepEqual(record.result, { fixture: true });
      assert.equal(record.progress, 1);
      assert.deepEqual(queue.submit(id, 'fixture'), record);
      return record.state;
    });
    assert.deepEqual(observed, outcomes);
    assert.equal(queue.claim(), undefined);

    const unstarted = randomUUID();
    queue.submit(unstarted, 'fixture', 3);
    const firstClaim = queue.claim();
    queue.returnUnstarted(firstClaim);
    assert.equal(operator.status(unstarted).state, 'queued');
    assert.equal(operator.status(unstarted).priority, 3);
    const secondClaim = queue.claim();
    assert.equal(secondClaim.script, 'fixture');
    assert.notEqual(secondClaim.run, firstClaim.run);
    queue.returnUnstarted(firstClaim);
    assert.equal(operator.status(unstarted).state, 'running');
    operator.control(unstarted, 'cancel');
    queue.returnUnstarted(secondClaim);
    assert.equal(operator.status(unstarted).state, 'cancelled');
    assert.equal(queue.claim(), undefined);
  });
}
