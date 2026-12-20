import test from 'node:test';
import assert from 'node:assert/strict';
import {
  editingConfiguration,
  editingPlan,
  expectedEditingEffects,
  installEditingEvents,
} from '../deploy/attention-test/editing-plan.mjs';
test('editing mode is opt in and predeclares finite three or five owner workloads', () => {
  assert.throws(() => editingConfiguration({}));
  for (const count of ['3', '5']) {
    const c = editingConfiguration({
      AGENTLANE_ATTENTION_EDITING: '1',
      AGENTLANE_ATTENTION_OWNERS: count,
    });
    assert.equal(c.owners, Number(count));
    assert.equal(c.rounds, 8);
    assert.equal(c.maxCycles, 120);
    assert.equal(c.tabs, false);
    assert.equal(expectedEditingEffects(c.owners).length, c.owners * 8);
  }
  for (const count of ['1', '2', '4', '6', 'NaN'])
    assert.throws(() =>
      editingConfiguration({ AGENTLANE_ATTENTION_EDITING: '1', AGENTLANE_ATTENTION_OWNERS: count }),
    );
  assert.throws(() =>
    editingConfiguration({ AGENTLANE_ATTENTION_EDITING: '1', AGENTLANE_ATTENTION_SCOPED: '1' }),
  );
});
test('selection deletion copy and changing clipboard paste have exact independent text oracles', () => {
  const plan = editingPlan(0);
  assert.deepEqual(
    plan.map((s) => s.command),
    ['begin 0', 'delete', 'insert', 'select', 'copy', 'endpaste', 'clip 0', 'paste'],
  );
  assert.equal(plan[0].value, 'draft-0000-abcd');
  assert.equal(plan[1].value, 'draft-0000-');
  assert.equal(plan[2].value, 'draft-0000-edit');
  assert.deepEqual(plan[3].selection, [0, 15]);
  assert.equal(plan[5].value, 'draft-0000-editdraft-0000-edit');
  assert.equal(plan[7].value, 'draft-0000-editdraft-0000-editclip-0000');
  assert.notEqual(editingPlan(1)[7].value, plan[7].value);
  assert(Object.isFrozen(plan[3].selection));
  assert.throws(() => editingPlan(120));
  assert.throws(() => editingPlan(-1));
});
test('planned tab classification requires exact destination and bounded intent; unrelated activity stays unexpected', (t) => {
  const previousChrome = globalThis.chrome,
    previousEvents = globalThis.editingEvents;
  let activated, focused;
  globalThis.chrome = {
    tabs: {
      onActivated: {
        addListener(fn) {
          activated = fn;
        },
      },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: {
        addListener(fn) {
          focused = fn;
        },
      },
    },
  };
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
    if (previousEvents === undefined) delete globalThis.editingEvents;
    else globalThis.editingEvents = previousEvents;
  });
  installEditingEvents({ humanWindow: 7 });
  activated({ windowId: 8, tabId: 99 });
  assert.equal(editingEvents.unexpectedTabActivations, 0);
  editingEvents.pending = { tab: 12, until: Date.now() + 10000 };
  activated({ windowId: 7, tabId: 11 });
  assert.equal(editingEvents.unexpectedTabActivations, 1);
  activated({ windowId: 7, tabId: 12 });
  assert.equal(editingEvents.plannedTabActivations, 1);
  assert.equal(editingEvents.pending, null);
  activated({ windowId: 7, tabId: 12 });
  assert.equal(editingEvents.unexpectedTabActivations, 2);
  editingEvents.pending = { tab: 11, until: Date.now() - 1 };
  activated({ windowId: 7, tabId: 11 });
  assert.equal(editingEvents.unexpectedTabActivations, 3);
  focused(7);
  focused(-1);
  focused(8);
  assert.equal(editingEvents.foregroundChanges, 1);
});
