import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ControlRegistry } from '../src/control-registry.js';

test('registry admissions and handoffs roll back on busy commits', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-registry-busy-'));
  const directory = join(root, 'control');
  const runtime = new ControlRegistry(directory, true);
  const operator = new ControlRegistry(directory);
  t.after(() => {
    operator.close();
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = runtime.start(['workspace']);
  operator.db.exec('BEGIN');
  try {
    assert.equal(operator.controlState(id), 'enabled');
    assert.throws(
      () => runtime.begin(id, 'workspace', 'edit'),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details?.retrySafe === true,
    );
    assert.throws(
      () => runtime.requestHandoff(id, 'workspace', 'review', 'manual_review', { wait: false }),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details?.retrySafe === true,
    );
  } finally {
    operator.db.exec('ROLLBACK');
  }
  assert.deepEqual(runtime.history(id), []);
  assert.deepEqual(operator.pendingHandoffs(), []);
  assert.throws(() => operator.handoffStatus(id, 'review'), /Unknown assistance request/);
  operator.set(id, 'cancelled');
  operator.db.exec('BEGIN IMMEDIATE');
  try {
    assert.equal(runtime.heartbeat(id), 'cancelled');
  } finally {
    operator.db.exec('ROLLBACK');
  }
  operator.db.exec('BEGIN EXCLUSIVE');
  try {
    const isBusy = (error) => error.details?.code === 'RESOURCE_BUSY';
    assert.throws(() => runtime.controlState(id, { wait: false }), isBusy);
    assert.throws(() => runtime.fenceClosedConnection(id, { wait: false }), isBusy);
  } finally {
    operator.db.exec('ROLLBACK');
  }
  runtime.fenceClosedConnection(id, { wait: false });
  assert.equal(runtime.controlState(id), 'cancelled');
  assert.throws(
    () => runtime.begin(id, 'workspace', 'edit'),
    (error) =>
      /suspended by operator cancellation/.test(error.message) &&
      error.details?.code === 'RUNTIME_CANCELLED' &&
      error.details.mayHaveExecuted === false &&
      error.details.retrySafe === false,
  );
  assert.equal(runtime.history(id)[0].outcome, 'operator cancellation');
});

test('a stale operator picker cannot change a handoff after the connection ends', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-handoff-'));
  const directory = join(root, 'control');
  const runtime = new ControlRegistry(directory, true);
  const operator = new ControlRegistry(directory);
  t.after(() => {
    operator.close();
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  });

  const decisions = [];
  for (const terminalState of ['closed', 'cancelled']) {
    for (const [before, action] of [
      ['waiting', 'take'],
      ['waiting', 'decline'],
      ['human_control', 'handback'],
    ]) {
      const id = runtime.start(['workspace']);
      runtime.requestHandoff(id, 'workspace', 'edit', 'manual_review');
      if (before === 'human_control') operator.decideHandoff(id, 'edit', 'take');
      assert.ok(operator.pendingHandoffs().some((row) => row.agent === id && row.state === before));
      if (terminalState === 'closed') runtime.end(id);
      else runtime.set(id, 'cancelled');
      assert.ok(!operator.pendingHandoffs().some((row) => row.agent === id));
      try {
        operator.decideHandoff(id, 'edit', action);
        decisions.push({ terminalState, action, accepted: true });
      } catch (error) {
        assert.match(error.message, /Assistance request state changed/);
        assert.equal(runtime.handoffStatus(id, 'edit').state, before);
        decisions.push({ terminalState, action, accepted: false });
      }
    }
  }
  assert.deepEqual(
    decisions.filter((decision) => decision.accepted),
    [],
  );

  const active = runtime.start(['workspace']);
  runtime.requestHandoff(active, 'workspace', 'edit', 'manual_review');
  runtime.set(active, 'paused');
  assert.equal(operator.decideHandoff(active, 'edit', 'take').state, 'human_control');
  assert.equal(operator.decideHandoff(active, 'edit', 'handback').state, 'returned');
  assert.equal(runtime.heartbeat(active), 'paused');
  const activeRow = () => runtime.list().find(({ id }) => id === active);
  const lastHeartbeat = activeRow().seen;
  runtime.set(active, 'cancelled');
  assert.equal(operator.controlState(active), 'cancelled');
  assert.equal(activeRow().seen, lastHeartbeat);
});

test('operator cancellation and a staged commit reservation have one order', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-cancel-fence-'));
  const directory = join(root, 'control');
  const adapter = new ControlRegistry(directory, true);
  const operator = new ControlRegistry(directory);
  t.after(() => {
    operator.close();
    adapter.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = adapter.start(['workspace']);
  // The operator uses a distinct connection and cannot publish cancellation while the commit holds it.
  operator.db.exec('PRAGMA busy_timeout=0');
  const unlock = adapter.lockActiveConnection(id);
  try {
    assert.throws(() => operator.set(id, 'cancelled'), /database is locked/);
    assert.throws(
      () => operator.lockActiveConnection(id, { wait: false }),
      (error) => error.details?.code === 'RESOURCE_BUSY' && error.details?.retrySafe === true,
    );
    assert.equal(operator.controlState(id), 'enabled');
  } finally {
    unlock();
  }
  operator.set(id, 'cancelled');
  assert.throws(
    () => adapter.lockActiveConnection(id),
    (error) => error.details?.code === 'RUNTIME_CANCELLED',
  );
  assert.throws(() => adapter.begin(id, 'workspace', 'edit'), /suspended by operator cancellation/);
  assert.equal(operator.history(id)[0].outcome, 'operator cancellation');
  const peer = operator.start(['workspace']);
  const acknowledged = operator.begin(peer, 'workspace', 'edit');
  operator.begin(peer, 'workspace', 'editorInput');
  operator.set(peer, 'paused');
  adapter.lockActiveConnection(peer)();
  operator.fenceClosedConnection(peer);
  assert.throws(
    () => adapter.lockActiveConnection(peer),
    (error) => error.details?.code === 'RUNTIME_CONNECTION_ENDED',
  );
  assert.deepEqual(
    operator.history(peer).map(({ outcome }) => outcome),
    ['running', 'running'],
  );
  assert.equal(operator.finish(acknowledged, 10, 'acknowledged', 25), true);
  assert.equal(operator.finish(acknowledged, 10, 'unknown', 40), false);
  assert.equal(
    operator.history(peer).find(({ outcome }) => outcome === 'acknowledged').elapsed,
    15,
  );
  operator.end(peer);
  assert.deepEqual(
    operator.history(peer).map(({ outcome }) => outcome),
    ['unknown', 'acknowledged'],
  );
});
