// Pure plans and fixed event handlers. No display or browser is opened here.
export function editingConfiguration(env) {
  if (
    env.AGENTLANE_ATTENTION_EDITING !== '1' ||
    !['0', undefined].includes(env.AGENTLANE_ATTENTION_SCOPED)
  )
    throw Error('Explicit editing mode without mixed scope required');
  const owners = Number(env.AGENTLANE_ATTENTION_OWNERS ?? 3);
  if (![3, 5].includes(owners) || !['0', '1'].includes(env.AGENTLANE_ATTENTION_TABS ?? '0'))
    throw Error('Choose three or five owners and optional fixed tab mode');
  return Object.freeze({
    owners,
    rounds: 8,
    maxCycles: 120,
    cycleMs: 1000,
    deadlineMs: 150000,
    tabs: env.AGENTLANE_ATTENTION_TABS === '1',
  });
}
export function editingPlan(index) {
  if (!Number.isInteger(index) || index < 0 || index >= 120) throw Error('Cycle limit');
  const suffix = String(index).padStart(4, '0'),
    base = 'draft-' + suffix + '-edit',
    clip = 'clip-' + suffix;
  return [
    { command: 'begin ' + index, value: 'draft-' + suffix + '-abcd' },
    { command: 'delete', value: 'draft-' + suffix + '-' },
    { command: 'insert', value: base },
    { command: 'select', value: base, selection: Object.freeze([0, base.length]) },
    { command: 'copy', value: base, selection: Object.freeze([0, base.length]) },
    { command: 'endpaste', value: base + base },
    { command: 'clip ' + index, value: base + base },
    { command: 'paste', value: base + base + clip },
  ].map((step) => Object.freeze(step));
}
export function expectedEditingEffects(owners, rounds = 8) {
  if (![3, 5].includes(owners) || rounds !== 8) throw Error('Fixed cohort required');
  return Array.from({ length: owners }, (_, owner) =>
    Array.from({ length: rounds }, (_, round) => `agent-${owner}-round-${round}`),
  )
    .flat()
    .sort();
}
// Serialized as packaged fixture code into the disposable extension worker.
export function installEditingEvents({ humanWindow }) {
  globalThis.editingEvents = {
    plannedTabActivations: 0,
    unexpectedTabActivations: 0,
    foregroundChanges: 0,
    pending: null,
  };
  chrome.tabs.onActivated.addListener((event) => {
    if (event.windowId !== humanWindow) return;
    const state = globalThis.editingEvents,
      p = state.pending;
    if (p && p.tab === event.tabId && Date.now() <= p.until) {
      state.plannedTabActivations++;
      state.pending = null;
    } else state.unexpectedTabActivations++;
  });
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== humanWindow && id !== chrome.windows.WINDOW_ID_NONE)
      globalThis.editingEvents.foregroundChanges++;
  });
}
