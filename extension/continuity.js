import { interventionReasons } from './errors.js';
import { restoreAccessPolicies } from './starting-websites.js';

// A failed checkpoint cannot grant any new authority. The much smaller
// exclusion record refers only to targets in the existing witness.
async function persistRestrictions(store, record) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await store.set(record);
      return true;
    } catch {
      // Replacing the same deny-only record is idempotent.
    }
  }
  return false;
}

// A failed startup can still receive move events until Chrome terminates
// the worker. Keep only vetoes against existing witnesses. If the witness
// itself was unreadable, a single bit excludes the whole uncertain set.
export class StartupLosses {
  constructor(store) {
    this.store = store;
    this.tabs = new Set();
    this.windows = new Set();
    this.writes = Promise.resolve();
    this.pendingCount = 0;
  }
  async stop() {
    // The regular checkpoint hook is unavailable during a stalled or
    // failed startup. Do not overwrite a witness we have yet to verify.
    if (!(await persistRestrictions(this.store, { continuityStop: true })))
      throw Error('Chrome could not save the stop in browser session memory.');
  }
  record(kind, id) {
    if (this.failed && this.witness) {
      const { windowId, owners } = this.witness;
      if (kind === 'windows' ? id !== windowId : !owners.some((s) => s.tabId === id)) return;
    }
    const lost = this[kind];
    if (lost.size < 256) lost.add(id);
    else if (!lost.has(id)) this.overflow = true;
    if (this.failed) this.persist();
  }
  persist() {
    this.failed = true;
    if (!this.overflow && !this.tabs.size && !this.windows.size) return this.writes;
    const all = !this.witness || this.overflow || this.windows.has(this.witness.windowId);
    const veto = all
      ? true
      : this.witness.owners.filter((s) => this.tabs.has(s.tabId)).map((s) => s.target);
    const count = all ? Infinity : veto.length;
    if (count <= this.pendingCount) return this.writes;
    this.pendingCount = count;
    // Serialize growing sets. Never replace the saved stop flag or publish
    // a fresh owner when startup couldn't finish checking browser state.
    this.writes = this.writes.then(async () => {
      this.writeFailed = !(await persistRestrictions(this.store, { continuityVeto: veto }));
      if (this.writeFailed && this.pendingCount === count) this.pendingCount = 0;
    });
    return this.writes;
  }
}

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
  async excludeChangedOwners(snapshot) {
    // Keep prior exclusions through repeated failures. Only a successful
    // full replacement can clear them. Never infer a new owner from a tab ID.
    if (this.veto !== true) {
      const excluded = new Set(this.veto);
      for (const saved of this.witness?.owners ?? []) {
        const current = snapshot.owners.find((s) => s.session === saved.session);
        if (
          !current ||
          current.tabId !== saved.tabId ||
          current.surfaceId !== saved.surfaceId ||
          (current.target && current.target !== saved.target)
        ) {
          excluded.add(saved.target);
          continue;
        }
        if (snapshot.stopped) continue;
        if (
          (current.failed && !saved.failed) ||
          (current.releaseOnly && !saved.releaseOnly) ||
          (current.releasePending && !saved.releasePending) ||
          (current.access === 'observe' && saved.access !== 'observe')
        )
          excluded.add(saved.target);
      }
      this.veto = excluded.size ? [...excluded] : undefined;
    }
    // A global stop fences every target while preserving exact release
    // handles. Moved or replaced targets still require their own veto.
    if (!this.veto && !snapshot.stopped) return true;
    return persistRestrictions(this.api.storage.session, {
      ...(this.veto ? { continuityVeto: this.veto } : {}),
      ...(snapshot.stopped ? { continuityStop: true } : {}),
    });
  }
  save(grant, unsaved = []) {
    const lane = this.lane;
    const snapshot = {
      schema: 1,
      environment: this.environment,
      ...(unsaved.length ? { unsavedPolicies: Object.fromEntries(unsaved) } : {}),
      ...(lane.accessStopped ? { stopped: true } : {}),
      windowId: lane.windowId,
      workspaceId: lane.workspaceId,
      mode: lane.mode,
      origins: [...lane.origins],
      owners: [...lane.sessions]
        .filter(
          ([, s]) =>
            !s.releaseComplete && (s.persistent || s.staged || s.releaseOnly || s.releaseOnRestart),
        )
        .map(([session, s]) => {
          const releaseOnly = s.releaseOnly || s.releaseOnRestart;
          return {
            session,
            tabId: s.tabId,
            surfaceId: s.surfaceId,
            stagedOrigin: !releaseOnly && s.staged ? s.stagedOrigin : undefined,
            intervention: releaseOnly ? undefined : s.intervention,
            access: s === grant ? 'interact' : s.access,
            controlEpoch: s.controlEpoch,
            // Older readers skip failed owners. They must never turn a
            // stopped target into a resumable session after a downgrade.
            failed: Boolean(s.failed || releaseOnly),
            ...(releaseOnly ? { releaseOnly: true, uncertain: Boolean(s.uncertain) } : {}),
            releasePending: Boolean(s.releasePending),
          };
        }),
    };
    const next = this.tail.then(async () => {
      try {
        const targets = snapshot.owners.length
          ? await lane.readMetadata(() => this.api.debugger.getTargets())
          : [];
        if (!Array.isArray(targets)) throw Error('Browser targets unavailable');
        snapshot.owners = snapshot.owners
          .map((s) => ({
            ...s,
            target: targets.find((t) => t.tabId === s.tabId && t.type === 'page')?.id,
          }))
          .filter((s) => s.target);
        // A delayed Chrome removal names rule IDs, not the old tab. Carry
        // the allocation floor even when the last owner was released.
        if (lane.safety.reservedThrough) snapshot.ruleIdLimit = lane.safety.reservedThrough;
        await this.api.storage.session.set({
          continuity: snapshot,
          continuityVeto: null,
          continuityStop: null,
        });
        this.witness = snapshot;
        this.veto = undefined;
      } catch {
        lane.failed =
          'Chrome could not save the browser session. Review the held tabs before reconnecting.';
        if (!(await this.excludeChangedOwners(snapshot)))
          lane.failed =
            'Chrome could not save the recovery record. Stop access and review the tabs before restarting.';
        throw Error(lane.failed);
      }
    });
    this.tail = next.catch(() => {});
    return next;
  }
  async restore(losses) {
    // Only cold-start metadata reads get a second attempt. A missing
    // reply cannot establish removal or authorize a browser operation.
    const readRecoveryEvidence = async (read) =>
      (await this.lane.readMetadata(read)) ?? this.lane.readMetadata(read);
    const stored = await readRecoveryEvidence(() =>
      this.api.storage.session.get(['continuity', 'continuityVeto', 'continuityStop']),
    );
    if (!stored) throw Error('Chrome could not read the saved browser session.');
    if (stored.continuityStop != null) this.lane.accessStopped = true;
    const { continuity: snapshot } = stored;
    if (!snapshot) return { level: 'SAFE_FAILURE', restored: 0 };
    if (
      snapshot.schema !== 1 ||
      snapshot.environment !== this.environment ||
      !Array.isArray(snapshot.owners) ||
      snapshot.owners.length > 64 ||
      (snapshot.stopped !== undefined && snapshot.stopped !== true)
    )
      throw Error('Invalid browser-session continuity state');
    if (snapshot.ruleIdLimit !== undefined) this.lane.safety.reserveThrough(snapshot.ruleIdLimit);
    // A local settings write may have failed. A global stop also applies
    // when the workspace disappeared or had no tabs to recover.
    if (snapshot.stopped) this.lane.accessStopped = true;
    // A local write can fail or be in progress when this worker is lost.
    // This backup can only restrict the same logical session. It confers
    // no authority to resume a tab, even if the target has disappeared.
    for (const [session] of restoreAccessPolicies(snapshot.unsavedPolicies))
      this.lane.recordAccessPolicy(session, 'observe');
    if (
      this.policy &&
      (snapshot.mode !== this.policy.mode ||
        JSON.stringify(snapshot.origins) !== JSON.stringify(this.policy.websites))
    ) {
      this.veto = true;
      return { level: 'SAFE_FAILURE', restored: 0, revoked: true };
    }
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
        (owner.releaseOnly !== undefined && (owner.releaseOnly !== true || !owner.failed)) ||
        (owner.uncertain !== undefined && typeof owner.uncertain !== 'boolean') ||
        (owner.releasePending !== undefined && typeof owner.releasePending !== 'boolean') ||
        sessions.has(owner.session) ||
        tabs.has(owner.tabId)
      )
        throw Error('Invalid browser-session owner witness');
      sessions.add(owner.session);
      tabs.add(owner.tabId);
    }
    if (!Number.isInteger(snapshot.windowId) || snapshot.windowId < 0)
      return { level: 'SAFE_FAILURE', restored: 0 };
    this.witness = snapshot;
    if (losses) losses.witness = snapshot;
    const veto = stored.continuityVeto;
    if (veto != null) {
      this.veto = [];
      for (const owner of snapshot.owners) {
        if (!Array.isArray(veto) || veto.includes(owner.target)) {
          this.veto.push(owner.target);
          losses ??= { tabs: new Set(), windows: new Set() };
          losses.tabs.add(owner.tabId);
        }
      }
    }
    const w = await readRecoveryEvidence(() => this.api.windows.get(snapshot.windowId));
    if (w && w.id !== snapshot.windowId)
      return { level: 'SAFE_FAILURE', restored: 0, revoked: true };
    // Do all fallible reads before publishing any owner. A tab can leave
    // and return during a sibling's lookup, keeping the same target ID.
    // At most 64 distinct tab IDs were validated above. Read them together
    // so a stalled browser does not charge one deadline per saved owner.
    const current = new Map(
      await Promise.all(
        snapshot.owners.map(async ({ tabId }) => [
          tabId,
          await readRecoveryEvidence(() => this.api.tabs.get(tabId)),
        ]),
      ),
    );
    const targets = await readRecoveryEvidence(() => this.api.debugger.getTargets());
    if (!Array.isArray(targets)) throw Error('Chrome could not verify the saved browser targets.');
    const rules = await readRecoveryEvidence(() =>
      this.api.declarativeNetRequest.getSessionRules(),
    );
    if (!Array.isArray(rules)) throw Error('Chrome could not verify the saved browser rules.');
    this.lane.safety.observeRules(rules);
    if (losses?.overflow || losses?.windows.has(snapshot.windowId))
      return { level: 'SAFE_FAILURE', restored: 0, revoked: true };
    const candidates = [];
    let revoked = false;
    for (const s of snapshot.owners) {
      const tab = current.get(s.tabId);
      const witness = targets.find(
        (t) => t.tabId === s.tabId && t.type === 'page' && t.id === s.target,
      );
      // Existing browser-held policy is part of the witness. No fresh installation
      // of rules on an unverifiable target can manufacture continuity.
      const guarded = rules.some(
        (r) =>
          r.condition.tabIds?.length === 1 &&
          r.condition.tabIds[0] === s.tabId &&
          r.action.type === 'modifyHeaders',
      );
      if (
        losses?.tabs.has(s.tabId) ||
        (tab?.id === s.tabId &&
          Number.isSafeInteger(tab.windowId) &&
          tab.windowId >= 0 &&
          tab.windowId !== snapshot.windowId)
      ) {
        revoked = true;
        // An event or remembered ID alone cannot justify touching a tab.
        if (tab?.id === s.tabId && witness && guarded) this.lane.retireTabGuards(s.tabId);
        continue;
      }
      if (
        tab?.id !== s.tabId ||
        tab.windowId !== snapshot.windowId ||
        !witness ||
        !guarded ||
        typeof s.session !== 'string' ||
        (s.failed && !s.releaseOnly)
      ) {
        // There will be no live owner to receive later move events.
        // The older witness must not authorize a subsequent worker.
        revoked = true;
        continue;
      }
      candidates.push(s);
    }
    // A live tab with the exact debugger target and retained guards also
    // proves which window still exists. It cannot prove focus. Setup,
    // handback and all input still require their own live window checks.
    if (!w && !candidates.length) return { level: 'SAFE_FAILURE', restored: 0, revoked };
    const windowId = w?.id ?? current.get(candidates[0].tabId).windowId;
    this.lane.configure(windowId, snapshot.origins, snapshot.mode);
    if (typeof snapshot.workspaceId === 'string') this.lane.workspaceId = snapshot.workspaceId;
    for (const s of candidates) {
      // Header evidence alone cannot prove that the browser still blocks
      // disallowed documents. Preserve a release handle, never a handback.
      const incomplete =
        !this.lane.accessStopped &&
        !s.releaseOnly &&
        !this.lane.safety.hasDocumentPolicy(s.tabId, rules);
      if (incomplete) revoked = true;
      const releaseOnly = this.lane.accessStopped || s.releaseOnly === true || incomplete;
      this.lane.sessions.set(s.session, {
        session: s.session,
        tabId: s.tabId,
        persistent: !releaseOnly && !s.stagedOrigin,
        surfaceId: typeof s.surfaceId === 'string' ? s.surfaceId : crypto.randomUUID(),
        staged: !releaseOnly && Boolean(s.stagedOrigin),
        stagedOrigin: releaseOnly ? undefined : s.stagedOrigin,
        intervention:
          !releaseOnly &&
          s.intervention &&
          Object.hasOwn(interventionReasons, s.intervention.reason)
            ? { id: s.intervention.id, reason: s.intervention.reason, state: 'REQUESTED' }
            : undefined,
        access: this.lane.policies.get(s.session) || s.access,
        control: 'HUMAN_CONTROL',
        controlEpoch: s.controlEpoch + 1,
        suspended: releaseOnly || !s.stagedOrigin,
        ...(releaseOnly
          ? {
              releaseOnly: true,
              uncertain: incomplete || s.uncertain !== false || s.releasePending === true,
            }
          : {}),
        frame: null,
        detached: true,
        reconciled: true,
        detachReason: 'target_closed',
        navigationRevision: 0,
        releasePending: s.releasePending === true,
        generation: this.lane.generation,
        recoveryLevel: releaseOnly ? 'RELEASE_ONLY' : 'EXACT_TARGET_REQUIRES_HANDBACK',
      });
    }
    return {
      level: this.lane.accessStopped ? 'RELEASE_ONLY' : 'EXACT_TARGET_REQUIRES_HANDBACK',
      restored: candidates.length,
      revoked,
    };
  }
}
