import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ControlRegistry } from '../src/control-registry.js';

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
