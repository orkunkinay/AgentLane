import { interventionReasons } from './errors.js';

// Browser-session memory is a witness, not disk tab-ID authority. Restoration always
// requires human handback; no operation/token or page content is persisted here.
export class Continuity {
  constructor(lane, api, environment, policy) {
    this.lane = lane;
    this.api = api;
    this.environment = environment;
    this.policy = policy;
    this.tail = Promise.resolve();
  }
  save() {
    const lane = this.lane;
    const snapshot = {
      schema: 1,
      environment: this.environment,
      windowId: lane.windowId,
      workspaceId: lane.workspaceId,
      mode: lane.mode,
      origins: [...lane.origins],
      owners: [...lane.sessions]
        .filter(([, s]) => s.persistent || s.staged)
        .map(([session, s]) => ({
          session,
          tabId: s.tabId,
          surfaceId: s.surfaceId,
          stagedOrigin: s.staged ? s.stagedOrigin : undefined,
          intervention: s.intervention,
          access: s.access,
          controlEpoch: s.controlEpoch,
          failed: Boolean(s.failed),
          releasePending: Boolean(s.releasePending),
        })),
    };
    const next = this.tail.then(async () => {
      const targets = await this.api.debugger.getTargets();
      snapshot.owners = snapshot.owners
        .map((s) => ({
          ...s,
          target: targets.find((t) => t.tabId === s.tabId && t.type === 'page')?.id,
        }))
        .filter((s) => s.target);
      await this.api.storage.session.set({ continuity: snapshot });
    });
    this.tail = next.catch(() => {
      lane.failed =
        'Could not persist browser-session ownership witness; release/review owned tabs.';
    });
    return next;
  }
  async restore() {
    const { continuity: snapshot } = await this.api.storage.session.get('continuity');
    if (!snapshot) return { level: 'SAFE_FAILURE', restored: 0 };
    if (
      snapshot.schema !== 1 ||
      snapshot.environment !== this.environment ||
      !Array.isArray(snapshot.owners) ||
      snapshot.owners.length > 64
    )
      throw Error('Invalid browser-session continuity state');
    if (
      this.policy &&
      (snapshot.mode !== this.policy.mode ||
        JSON.stringify(snapshot.origins) !== JSON.stringify(this.policy.websites))
    )
      return { level: 'SAFE_FAILURE', restored: 0 };
    const sessions = new Set(),
      tabs = new Set();
    for (const owner of snapshot.owners) {
      if (
        !owner ||
        typeof owner.session !== 'string' ||
        !owner.session ||
        owner.session.length > 100 ||
        !Number.isInteger(owner.tabId) ||
        typeof owner.target !== 'string' ||
        !owner.target ||
        owner.target.length > 128 ||
        !['observe', 'interact'].includes(owner.access) ||
        !Number.isSafeInteger(owner.controlEpoch) ||
        owner.controlEpoch < 0 ||
        typeof owner.failed !== 'boolean' ||
        (owner.releasePending !== undefined && typeof owner.releasePending !== 'boolean') ||
        sessions.has(owner.session) ||
        tabs.has(owner.tabId)
      )
        throw Error('Invalid browser-session owner witness');
      sessions.add(owner.session);
      tabs.add(owner.tabId);
    }
    const w = await this.api.windows.get(snapshot.windowId).catch(() => null);
    if (!w) return { level: 'SAFE_FAILURE', restored: 0 };
    const targets = await this.api.debugger.getTargets();
    const rules = await this.api.declarativeNetRequest.getSessionRules();
    this.lane.configure(w.id, snapshot.origins, snapshot.mode);
    if (typeof snapshot.workspaceId === 'string') this.lane.workspaceId = snapshot.workspaceId;
    let restored = 0;
    for (const s of snapshot.owners) {
      const tab = await this.api.tabs.get(s.tabId).catch(() => null);
      const witness = targets.find(
        (t) => t.tabId === s.tabId && t.type === 'page' && t.id === s.target,
      );
      // Existing browser-held policy is part of the witness. No fresh installation
      // of rules on an unverifiable target can manufacture continuity.
      const guarded = rules.some(
        (r) => r.condition.tabIds?.includes(s.tabId) && r.action.type === 'modifyHeaders',
      );
      if (
        !tab ||
        tab.windowId !== w.id ||
        !witness ||
        !guarded ||
        typeof s.session !== 'string' ||
        s.failed
      )
        continue;
      this.lane.sessions.set(s.session, {
        session: s.session,
        tabId: s.tabId,
        persistent: !s.stagedOrigin,
        surfaceId: typeof s.surfaceId === 'string' ? s.surfaceId : crypto.randomUUID(),
        staged: Boolean(s.stagedOrigin),
        stagedOrigin: s.stagedOrigin,
        intervention:
          s.intervention && Object.hasOwn(interventionReasons, s.intervention.reason)
            ? { id: s.intervention.id, reason: s.intervention.reason, state: 'REQUESTED' }
            : undefined,
        access: this.lane.policies.get(s.session) || s.access,
        control: 'HUMAN_CONTROL',
        controlEpoch: s.controlEpoch + 1,
        suspended: !s.stagedOrigin,
        frame: null,
        detached: true,
        reconciled: true,
        detachReason: 'target_closed',
        navigationRevision: 0,
        releasePending: s.releasePending === true,
        generation: this.lane.generation,
        recoveryLevel: 'EXACT_TARGET_REQUIRES_HANDBACK',
      });
      restored++;
    }
    return { level: 'EXACT_TARGET_REQUIRES_HANDBACK', restored };
  }
}
