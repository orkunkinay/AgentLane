import { CoordinationError } from './errors.js';

export function backgroundRequired() {
  return new CoordinationError(
    'BACKGROUND_TAB_REQUIRED',
    'Background tab required. Select the AgentLane workspace start tab, then switch back to your usual window.',
    {
      humanActionRequired: true,
      recovery:
        'Select the AgentLane workspace start tab, switch back to your usual window and take a fresh observation.',
    },
  );
}

// A short-lived check for one owner and the extension's own live start
// document. No tab index, title, cached ID or caller-supplied URL is authority.
// The caller holds the staging slot for every selection change.
export class WorkspaceSelection {
  constructor(lane, owner, authorize) {
    this.lane = lane;
    this.owner = owner;
    this.authorize = authorize;
    this.session = owner.session;
    this.tabId = owner.tabId;
    this.control = owner.control;
    this.epoch = owner.controlEpoch;
    this.revision = owner.navigationRevision;
    this.generation = lane.generation;
    this.windowId = lane.windowId;
    this.focus = lane.focusEpoch;
    this.slot = lane.selectionEpoch;
  }
  check() {
    const { lane, owner } = this;
    if (
      lane.accessStopped ||
      lane.failed ||
      owner.failed ||
      owner.releaseOnly ||
      owner.releasing ||
      owner.locating ||
      lane.cancelled.has(this.session) ||
      lane.sessions.get(this.session) !== owner ||
      owner.session !== this.session ||
      owner.tabId !== this.tabId ||
      owner.control !== this.control ||
      owner.controlEpoch !== this.epoch ||
      owner.navigationRevision !== this.revision ||
      lane.generation !== this.generation ||
      owner.generation !== this.generation ||
      lane.windowId !== this.windowId ||
      lane.focusEpoch !== this.focus ||
      (lane.selectionEpoch !== this.slot &&
        !(lane.selectionEpoch === this.slot + 1 && lane.selectedTab === this.pending))
    )
      throw backgroundRequired();
    this.authorize();
  }
  async target() {
    this.check();
    const { lane, windowId, tabId } = this;
    const [tab] = await Promise.all([lane.lookupTab(this.owner), lane.assertLane()]);
    this.check();
    if (!tab || tab.id !== tabId || tab.windowId !== windowId || typeof tab.active !== 'boolean')
      throw backgroundRequired();
    return tab;
  }
  async startDocument() {
    const { runtime } = this.lane.api;
    const url = runtime.getURL('anchor.html');
    const contexts = await this.lane.readMetadata(() =>
      runtime.getContexts({
        contextTypes: ['TAB'],
        windowIds: [this.windowId],
        documentUrls: [url],
      }),
    );
    this.check();
    if (!contexts) throw backgroundRequired();
    const [start] = contexts;
    if (
      contexts.length !== 1 ||
      start.contextType !== 'TAB' ||
      start.frameId !== 0 ||
      start.incognito !== false ||
      start.windowId !== this.windowId ||
      start.documentUrl !== url ||
      typeof start.documentId !== 'string' ||
      !start.documentId ||
      !Number.isSafeInteger(start.tabId) ||
      start.tabId < 0 ||
      start.tabId === this.tabId ||
      (this.start &&
        (start.documentId !== this.start.documentId || start.tabId !== this.start.tabId)) ||
      [...this.lane.sessions.values()].some((s) => s.tabId === start.tabId)
    )
      throw backgroundRequired();
    this.start = start;
  }
  async confirm(selected, validateTarget) {
    const { start, lane } = this;
    const [tab, anchor] = await Promise.all([
      this.target(),
      lane.readMetadata(() => lane.api.tabs.get(start.tabId)),
      this.startDocument(),
    ]);
    this.check();
    if (
      anchor?.id !== start.tabId ||
      anchor.windowId !== this.windowId ||
      anchor.url !== start.documentUrl ||
      anchor.pendingUrl ||
      anchor.status !== 'complete' ||
      anchor.active !== !selected ||
      tab.active !== selected ||
      tab.pendingUrl ||
      tab.status !== 'complete'
    )
      throw backgroundRequired();
    validateTarget?.(tab);
  }
  async select(target, validateTarget, consume) {
    try {
      this.check();
      if (!this.start) await this.startDocument();
      await this.confirm(!target, validateTarget);
      this.check();
      this.slot = this.lane.selectionEpoch;
      this.pending = target ? this.tabId : this.start.tabId;
      // No await, retries or focus edits between the final check and update.
      consume?.();
      const tab = await this.lane.api.tabs.update(this.pending, { active: true });
      this.check();
      if (tab?.id !== this.pending || tab.windowId !== this.windowId || tab.active !== true)
        throw backgroundRequired();
      await this.confirm(target, validateTarget);
      this.check();
    } catch {
      throw backgroundRequired();
    }
  }
}
